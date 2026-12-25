/* script-builder.js — everything behind /script (script.html).
 *
 * The page is the markup; this is the whole of its behaviour. It used to be
 * one long inline <script>, which meant it could not be `node --check`ed and
 * could not be read without scrolling past 200 lines of CSS.
 *
 * ── Why it is shaped like this ──────────────────────────────────────────
 * Adding a character used to take two to three seconds. Every click ran a
 * full repaint of four separate things: the whole roster's innerHTML, the
 * night-order arranger, the jinx editor, and every row of the panel to
 * repaint its tick. So the rules here are:
 *
 *   1. A click touches ONE sidebar row. Every row on the page is kept in
 *      `rowBySlug` when the list is drawn, so there is no query to run, and
 *      only a few hundred are ever on the page (see renderPanel).
 *   2. The roster is small (a script is 25-ish characters), so it is rebuilt
 *      whole — that is genuinely cheap, and nothing else is.
 *   3. The night order and the jinx list are only built when their tab is
 *      actually on screen. Off screen they are marked dirty and left alone.
 *   4. Anything that is nice-to-have rather than immediate — the jinx count
 *      on the tab, the credits line, saving to the library — happens in one
 *      debounced pass after the clicking stops.
 *
 * The other half is the shell: the document itself does not scroll (see the
 * .sbx block in tools.css), the two panes do. That is what removes the band
 * of empty page under the character list.
 *
 * ── What is stored where ───────────────────────────────────────────────
 *   botc_script          the current roster, an array of slugs. Shared with
 *                        publish-script.html and the "add to script" button
 *                        on character pages — do not rename it.
 *   botc_script_meta     the current script's details: name, author, night
 *                        order, jinx edits, the official-app options, and
 *                        editSlug when it is an edit of a published page.
 *                        publish-script.html reads all of it.
 *   botc_script_library  up to 50 saved scripts, each {id, chars, meta}.
 *                        Purely this page's; nothing else reads it. When
 *                        logged in it is also kept on the account
 *                        (/api/my-scripts; see "My Scripts on the account").
 *   botc_script_tab      {tab, lib, base}: which tab wrote the open script
 *                        last, which saved script it is, and the version of
 *                        it that tab last agreed with My Scripts on.
 *   botc_builder_prefs   panel width, inline abilities, which tab was open.
 *   caches 'botc-sb-feeds-1'  the last visit's copy of every feed this page
 *                        reads, so a return visit paints at once and the
 *                        network only has to say what moved (see start()).
 */
window.BotcData.toolSession().then(function (session) {
  'use strict';

  var SCRIPT_KEY = session.key('botc_script');
  var META_KEY = session.key('botc_script_meta');
  var LIB_KEY = session.key('botc_script_library');
  var PREF_KEY = 'botc_builder_prefs';
  var CREDITS_KEY = 'botc_script_credits_detail';
  var LIB_MAX = 50;
  var LIB_GONE_KEY = session.key('botc_script_library_gone');   // deleted here, not yet on the account
  var writeHeaders = { 'Content-Type': 'application/json', 'X-Tool-Owner': session.owner };
  var LIB_STASH_KEY = 'botc_script_library_stash'; // {owner: [entries]}: another account's unsent edits, kept for it

  var TEAMS = [['townsfolk', 'Townsfolk'], ['outsider', 'Outsider'], ['minion', 'Minion'],
               ['demon', 'Demon'], ['traveller', 'Traveller'], ['fabled', 'Fabled'],
               ['loric', 'Loric'], ['other', 'Other']];
  var TEAM_INDEX = {};
  TEAMS.forEach(function (t, i) { TEAM_INDEX[t[0]] = i; });
  /* The team a character is DRAWN under. A team no list here knows is drawn
     with Other, as everywhere else on the wiki; the row itself is untouched,
     so the export still says what the page says. */
  function teamKey(c) {
    var t = c && c.team;
    if (t === 'traveler') return 'traveller';
    return TEAM_INDEX[t] != null ? t : 'other';
  }

  var SITE_ROOT = new URL('.', location.href).href;

  // ── state ──────────────────────────────────────────────────────────────
  var allChars = [];        // this wiki's characters
  var officialChars = [];   // the official roster, merged with its night order
  var bySlug = Object.create(null); // both of the above, by slug (no prototype: 'constructor' is a slug)
  var order = [];           // the current script, in order
  var sel = Object.create(null); // the same, as a set, for O(1) "is it on?"
  var rowBySlug = Object.create(null); // slug -> the sidebar row's button element
  var rosterCache = null;   // rosterChars(), invalidated on every change

  var nightUI = null, jinxUI = null;
  var nightDirty = true, jinxDirty = true, analyseDirty = true;
  var activeTab = 'script';

  // How the roster is drawn (assets/script-builder-view.js). Never part of
  // the script: the same roster exports and publishes identically under
  // every view, so it lives with the browser's other preferences.
  var view = null;

  // ── tiny helpers ───────────────────────────────────────────────────────
  function $(id) { return document.getElementById(id); }
  /* Every mark on this page is an inline SVG from assets/ui-icons.js, drawn
     in currentColor so it takes the tone's own ink — see that file's header.
     A missing icon set costs a button its picture, never its label. */
  function ico(name, opts) { return window.UIIcons ? window.UIIcons.svg(name, opts) : ''; }
  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;')
      .replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  /* The 192px WebP thumbnail beside the art (PageRender.thumbSrc): ~8 KB
     against the original's ~150 KB, and this list draws hundreds of them. The
     Worker serves the original at the thumbnail URL when none exists yet.
     Every picture on this page goes through it, the peek card included: its
     72px box is inside what 192px covers on a 2x phone, and the thumbnail is
     already in the cache from the row that was just hovered, so the card
     paints at once instead of after a 150-700 KB download. Official rows
     get the bundled painted WebP (see thumbSrc). */
  function artOf(c) {
    if (c.own) return c.image ? localImg(c.image) : 'assets/logo/favicon.png';
    var PR = window.PageRender;
    if (PR && PR.thumbSrc) return PR.thumbSrc(c, '');
    if (c.art) return 'assets/' + c.art;
    if (typeof c.image === 'string' && c.image) return c.image;
    return 'assets/logo/favicon.png';
  }

  function debounce(fn, ms) {
    var t = null;
    return function () {
      if (t) clearTimeout(t);
      t = setTimeout(function () { t = null; fn(); }, ms);
    };
  }
  function readJSON(key, fallback) {
    try {
      var v = JSON.parse(localStorage.getItem(key));
      return v == null ? fallback : v;
    } catch (e) { return fallback; }
  }
  function writeJSON(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); }
    catch (e) {
      // private mode, or the browser's storage is full: say so, once
      if (!writeJSON.warned) { writeJSON.warned = true; setTimeout(function () { toast('This browser could not save. Download the JSON to keep your script.', 6000); }, 0); }
    }
  }
  // Latin letters and digits, or, for a name with none, its own letters.
  function slugify(x) {
    var s = String(x || '').toLowerCase();
    return s.replace(/[^a-z0-9]/g, '') || s.replace(/[^\p{L}\p{N}]/gu, '');
  }
  function uid() { return 's' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }

  function ago(ts) {
    var s = Math.max(0, Math.round((Date.now() - (ts || 0)) / 1000));
    if (s < 90) return 'just now';
    var m = Math.round(s / 60);
    if (m < 60) return m + ' min ago';
    var h = Math.round(m / 60);
    if (h < 24) return h + ' hr ago';
    var d = Math.round(h / 24);
    return d + ' day' + (d === 1 ? '' : 's') + ' ago';
  }

  // ── preferences ────────────────────────────────────────────────────────
  var prefs = readJSON(PREF_KEY, {}) || {};
  function savePrefs() { writeJSON(PREF_KEY, prefs); }

  // ── the current script ─────────────────────────────────────────────────
  /* Each tab works on its OWN copy of the script (`order` and `metaStr`, in
     memory). botc_script and botc_script_meta are only where that copy is
     shared: with publish-script, the character pages' "Add to Script", and
     the next page load. Two builder tabs used to share one script through
     them, so importing in one tab silently swapped the other's roster and
     export under its unchanged title. Now OWNER_KEY says which tab wrote the
     shared copy last and which saved script that was (see shareChanged()):
     a change from another tab to the SAME script is taken in whole, one to
     a different script is left alone, and a tab that comes back to the
     front writes its own copy back. */
  var TAB_ID = uid();
  var OWNER_KEY = session.key('botc_script_tab');
  var metaStr = '{}';
  function loadCurrent() {
    var arr = readJSON(SCRIPT_KEY, []);
    order = Array.isArray(arr) ? arr.filter(function (s) { return typeof s === 'string'; }) : [];
    sel = Object.create(null);
    order.forEach(function (s) { sel[s] = 1; });
    rosterCache = null;
    var m = readJSON(META_KEY, {});
    metaStr = JSON.stringify(m && typeof m === 'object' && !Array.isArray(m) ? m : {});
  }
  function shareOwner() { var o = readJSON(OWNER_KEY, null); return o && typeof o === 'object' ? o : {}; }
  /* Writes this tab's copy to the shared keys. `which` is 'order', 'meta'
     or nothing (both). While another tab holds them, a tab in the
     background keeps its copy to itself (it is still saved in My Scripts)
     and both keys go together, so the shared pair is never half one
     script and half another. */
  function writeShared(which) {
    var own = shareOwner();
    var mine = !own.tab || own.tab === TAB_ID;
    if (!mine && document.visibilityState === 'hidden') return;
    var lib = (JSON.parse(metaStr).libId) || '';
    if (!mine || own.lib !== lib) sayOwner(lib);
    if (!mine || which !== 'meta') writeJSON(SCRIPT_KEY, order);
    if (!mine || which !== 'order') {
      try { localStorage.setItem(META_KEY, metaStr); } catch (e) { writeJSON(META_KEY, JSON.parse(metaStr)); }
    }
  }
  function sayOwner(lib) {
    writeJSON(OWNER_KEY, { tab: TAB_ID, lib: lib, base: (seenVer[lib] && seenVer[lib].clean) || '' });
  }

  /* ── which versions of a saved script this tab has seen ──
     My Scripts can move on without this tab: another tab, another device
     through the account, a delete. Every version this tab opened, wrote or
     took over is noted by its content; a stored version that is none of
     them is somebody else's work, and is never written over (see
     syncLibrary). `clean` is the version with nothing of this tab's own on
     top. */
  var seenVer = Object.create(null);
  function contentKey(chars, meta) {
    var m = {};
    Object.keys(meta || {}).sort().forEach(function (k) { if (k !== 'libId') m[k] = meta[k]; });
    var s = JSON.stringify([chars || [], m]);
    // cyrb53: a few bytes to keep instead of the whole script
    var h1 = 0xdeadbeef, h2 = 0x41c6ce57;
    for (var i = 0; i < s.length; i++) {
      var ch = s.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return s.length.toString(36) + '.' + (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
  }
  function noteSeen(id, key) {
    if (!id) return;
    var v = seenVer[id] || (seenVer[id] = { keys: Object.create(null), clean: '' });
    v.keys[key] = 1;
    if (v.clean === key) return;
    v.clean = key;
    // Kept beside the shared copy, so a reload still knows what it was.
    if (getMeta().libId === id) {
      var own = shareOwner();
      if (!own.tab || own.tab === TAB_ID) sayOwner(id);
    }
  }

  function commitOrder() {
    writeShared('order');
    rosterCache = null;
    if (window.updateScriptBadge) window.updateScriptBadge();
  }
  function getMeta() { try { return JSON.parse(metaStr) || {}; } catch (e) { return {}; } }
  function setMeta(m) {
    m = m || {};
    metaStr = JSON.stringify(m);
    writeShared('meta');
    syncOwnChars(m);
    // An open JSON preview follows every change, so it always shows what
    // Copy and Download would give.
    if (paintJsonSoon) paintJsonSoon();
  }
  /* `how` says what kind of change this is for the undo stack: the default
     is one step; 'typed' coalesces a run of keystrokes into one; 'silent'
     records nothing (a restore, or bookkeeping such as libId). */
  function patchMeta(fn, how, label) {
    if (how === 'typed') markTyped(label); else if (how !== 'silent') mark(label);
    var m = getMeta(); fn(m); setMeta(m); settle();
  }

  /* The roster in the order the script page draws it: team by team, keeping
     the stored order inside each team (Array.sort is stable). Slugs this wiki
     has no character for are dropped from the objects but never from `order`
     itself — an imported script naming a character we do not have must not
     quietly lose it. */
  function rosterChars() {
    if (rosterCache) return rosterCache;
    rosterCache = order.map(function (s) { return bySlug[s]; }).filter(Boolean)
      .sort(function (a, b) {
        var ta = TEAM_INDEX[a.team] != null ? TEAM_INDEX[a.team] : 99;
        var tb = TEAM_INDEX[b.team] != null ? TEAM_INDEX[b.team] : 99;
        return ta - tb;
      });
    return rosterCache;
  }
  function missingSlugs() {
    return order.filter(function (s) { return !bySlug[s]; });
  }

  // ── night order + jinx edits live on the script's meta ──────────────────
  function getNightOrder() {
    var m = getMeta();
    return (m.nightOrder && typeof m.nightOrder === 'object') ? m.nightOrder : {};
  }
  function setNightOrder(o) {
    patchMeta(function (m) {
      if (o && ((o.first && o.first.length) || (o.other && o.other.length))) m.nightOrder = o;
      else delete m.nightOrder;
    }, '', o ? 'arrange the night order' : 'reset the night order');
  }
  function getJinxEdits() {
    var m = getMeta();
    return (m.jinxEdits && typeof m.jinxEdits === 'object') ? m.jinxEdits : {};
  }
  function setJinxEdits(e) {
    patchMeta(function (m) {
      if (e && ((e.off && e.off.length) || (e.add && e.add.length))) m.jinxEdits = e;
      else delete m.jinxEdits;
    }, '', 'edit the jinxes');
    analyseDirty = true;
    paintRoster();
  }

  // ── the script's shape (script-builder-tools.js) ────────────────────────
  /* How many of each team the script is aiming for; the default
     (13 / 4 / 4 / 4) is stored as nothing. It lives on the meta, so it
     travels with the script into My Scripts and a share link. */
  function shape() {
    return window.SBTools ? window.SBTools.shapeOf(getMeta()) : null;
  }
  function setShape(sh) {
    if (!window.SBTools) return;
    patchMeta(function (m) {
      var st = window.SBTools.shapeStore(sh);
      if (st) m.shape = st; else delete m.shape;
    }, '', 'change the shape');
    analyseDirty = true;
    paintCounts();
    paintShape();
    paintRandom();
    paintPanelNeeds();
    paintRoster();
    if (activeTab === 'analyse') ensurePane();
  }
  function charNotes() {
    var m = getMeta();
    return (m.charNotes && typeof m.charNotes === 'object') ? m.charNotes : {};
  }
  function setCharNote(slug, text) {
    text = String(text || '').trim().slice(0, 500);
    patchMeta(function (m) {
      var n = (m.charNotes && typeof m.charNotes === 'object') ? m.charNotes : {};
      if (text) n[slug] = text; else delete n[slug];
      if (Object.keys(n).length) m.charNotes = n; else delete m.charNotes;
    }, 'typed');
    paintRoster();
  }

  /* An ability rewritten for this script only (`meta.abilities[slug]`).
     Nothing is written back to the character: the roster, the peek card,
     the text copy and the export read it, the wiki page never does.
     Homebrew only, since an official character exports as a bare id. */
  function abilityEdits() {
    var m = getMeta();
    return (m.abilities && typeof m.abilities === 'object') ? m.abilities : {};
  }
  // A slug's own value in a plain object: 'constructor' is a slug too.
  function ownOf(o, k) { return Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined; }
  function abilityOf(c) {
    var a = !c.official && ownOf(abilityEdits(), c.slug);
    return typeof a === 'string' ? a : (c.ability || '');
  }
  function setAbility(slug, text) {
    var c = bySlug[slug];
    if (!c || c.official) return;
    text = String(text || '').trim().slice(0, 1000);
    if (text === (c.ability || '').trim()) text = '';
    var had = ownOf(abilityEdits(), slug);
    if ((had || '') === text) return;
    patchMeta(function (m) {
      var a = (m.abilities && typeof m.abilities === 'object') ? m.abilities : {};
      if (text) a[slug] = text; else delete a[slug];
      if (Object.keys(a).length) m.abilities = a; else delete m.abilities;
    }, '', (text ? 'edit ' : 'reset ') + c.name + "'s ability");
    paintRoster();
  }
  /* Characters made for this script alone (`meta.ownChars`, keyed by an
     "x-" slug): a name, a team, an ability and an icon, and no wiki page.
     They ride the meta, so My Scripts, the account sync, undo and share
     links carry them, and setMeta() puts them into bySlug, where the
     roster, the peek card and the export already look. One that has left
     the roster is dropped in the settle pass (pruneOwnChars). */
  var OWN_PREFIX = 'x-';
  // what a published script may hold (the Worker's SCRIPT_CHARACTERS_MAX)
  var SCRIPT_MAX = 200;
  var OWN_TEAMS = ['townsfolk', 'outsider', 'minion', 'demon', 'traveller', 'fabled', 'loric'];
  var ownSeen = Object.create(null);
  function ownChars(m) {
    m = m || getMeta();
    return (m.ownChars && typeof m.ownChars === 'object') ? m.ownChars : {};
  }
  function ownEntry(d) {
    d = d && typeof d === 'object' ? d : {};
    var images = Array.isArray(d.image) ? d.image : [d.image, d.imageAlt, d.imageAlt2];
    var out = {
      name: String(d.name || '').trim().slice(0, 60) || 'New character',
      team: OWN_TEAMS.indexOf(d.team) !== -1 ? d.team : (d.team === 'traveler' ? 'traveller' : 'townsfolk'),
      ability: String(d.ability || '').trim().slice(0, 500)
    };
    ['image', 'imageAlt', 'imageAlt2'].forEach(function (k, i) {
      if (typeof images[i] === 'string' && /^https:\/\//i.test(images[i])) out[k] = images[i].slice(0, 500);
    });
    // How it plays comes along too: a character imported from a file keeps
    // its place in the night, its reminders and its setup flag.
    var num = function (v) { v = Number(v); return v > 0 && isFinite(v) ? v : 0; };
    var list = function (v) {
      return (Array.isArray(v) ? v : []).filter(function (x) { return typeof x === 'string' && x.trim(); })
        .slice(0, 20).map(function (x) { return x.trim().slice(0, 60); });
    };
    ['firstNight', 'otherNight'].forEach(function (k) { if (num(d[k])) out[k] = num(d[k]); });
    ['firstNightReminder', 'otherNightReminder'].forEach(function (k) {
      if (typeof d[k] === 'string' && d[k].trim()) out[k] = d[k].trim().slice(0, 500);
    });
    ['reminders', 'remindersGlobal'].forEach(function (k) { if (list(d[k]).length) out[k] = list(d[k]); });
    if (d.setup === true) out.setup = true;
    if (Array.isArray(d.special) && d.special.length && JSON.stringify(d.special).length <= 2000) out.special = d.special;
    return out;
  }
  var OWN_PLAY = ['imageAlt', 'imageAlt2', 'firstNight', 'otherNight', 'firstNightReminder', 'otherNightReminder', 'reminders', 'remindersGlobal', 'setup', 'special'];
  function syncOwnChars(m) {
    var own = ownChars(m), author = String((m && m.author) || '').trim(), changed = false;
    Object.keys(ownSeen).forEach(function (s) {
      if (!own[s]) { delete bySlug[s]; delete ownSeen[s]; changed = true; }
    });
    Object.keys(own).forEach(function (s) {
      if (s.indexOf(OWN_PREFIX) !== 0) return;
      var d = ownEntry(own[s]);
      var c = ownSeen[s] || (ownSeen[s] = { slug: s, own: true });
      c.name = d.name; c.team = d.team; c.ability = d.ability; c.image = d.image || '';
      OWN_PLAY.forEach(function (k) { if (d[k] === undefined) delete c[k]; else c[k] = d[k]; });
      c.creator = author;
      bySlug[s] = c;
      changed = true;
    });
    if (changed) rosterCache = null;
  }
  function pruneOwnChars() {
    var m = getMeta(), own = ownChars(m);
    var gone = Object.keys(own).filter(function (s) { return !sel[s]; });
    if (!gone.length) return;
    gone.forEach(function (s) { delete own[s]; });
    if (Object.keys(own).length) m.ownChars = own; else delete m.ownChars;
    setMeta(m);
  }

  // The roster with this script's abilities in place, for what leaves the page.
  function withAbilities(chars) {
    var a = abilityEdits();
    if (!Object.keys(a).length) return chars;
    return chars.map(function (c) {
      return (!c.official && typeof ownOf(a, c.slug) === 'string') ? Object.assign({}, c, { ability: a[c.slug] }) : c;
    });
  }

  // ══════════════════════════════════════════════════════════════════════
  //  Selection
  // ══════════════════════════════════════════════════════════════════════
  function paintRow(slug) {
    var btn = rowBySlug[slug];
    if (!btn) return;
    var on = !!sel[slug];
    btn.classList.toggle('on', on);
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    // The row carries it as well, for the "hide what is already on the
    // script" view setting, which is one CSS rule off this class.
    var row = btn.parentNode && btn.parentNode.parentNode;
    if (row && row.classList.contains('sbx-add-row')) row.classList.toggle('on', on);
  }
  /* Returns true when it has already said something (the duplicate-name
     warning), so a caller with a toast of its own can hold it. */
  function toggle(slug) {
    var c = bySlug[slug];
    if (!sel[slug] && order.length >= SCRIPT_MAX) { toast('A script holds ' + SCRIPT_MAX + ' characters.'); return true; }
    mark((sel[slug] ? 'remove ' : 'add ') + (c ? c.name : slug));
    var spoke = false;
    if (sel[slug]) {
      delete sel[slug];
      var i = order.indexOf(slug);
      if (i !== -1) order.splice(i, 1);
    } else {
      sel[slug] = 1;
      order.push(slug);
      spoke = warnSameName(slug);
      noteRecent(slug);
    }
    commitOrder();
    paintRow(slug);
    afterChange();
    return spoke;
  }
  /* Two pages answering to one name on one script: the ids are qualified,
     but players will mix them up, so say so the moment it happens. */
  function warnSameName(slug) {
    var c = bySlug[slug];
    if (!c || !c.name) return;
    var nm = String(c.name).trim().toLowerCase();
    var twin = null;
    order.forEach(function (s) {
      if (s === slug || twin) return;
      var o = bySlug[s];
      if (o && String(o.name || '').trim().toLowerCase() === nm) twin = o;
    });
    if (twin) toast('Added ' + c.name + '. Another ' + c.name + (twin.creator ? ' (by ' + twin.creator + ')' : '') + ' is already on this script.', 3600);
    return !!twin;
  }
  /* Swap one character for a random one of the same team, in the same
     place in the order, from whatever the panel is showing. */
  function swapChar(slug) {
    var c = bySlug[slug];
    if (!c || !sel[slug]) return;
    var on = Object.create(null);
    order.forEach(function (s) { on[s] = 1; });
    var pool = visibleSidebarChars().filter(function (x) { return x.team === c.team && !on[x.slug]; });
    if (!pool.length) { toast('The panel has no other ' + c.team + ' to swap in.'); return; }
    var pick = pool[Math.floor(Math.random() * pool.length)];
    mark('swap ' + c.name);
    var i = order.indexOf(slug);
    order[i === -1 ? order.length : i] = pick.slug;
    delete sel[slug];
    sel[pick.slug] = 1;
    commitOrder();
    paintRow(slug);
    paintRow(pick.slug);
    afterChange();
    toast('Swapped ' + c.name + ' for ' + pick.name + '.');
  }
  /* Draw one team again: it goes and the seats are refilled to the shape
     (or to the same number, for a team with no target), from what the panel
     is showing. */
  function rerollTeam(team) {
    var T = window.SBTools;
    if (!T) return;
    var sh = shape();
    var cur = T.countTeams(rosterChars());
    var keep = order.filter(function (s) { var c = bySlug[s]; return !c || c.team !== team; });
    var only = {};
    TEAMS.forEach(function (t) { only[t[0]] = t[0] === team ? (sh[team] || cur[team]) : 0; });
    var kept = keep.map(function (s) { return bySlug[s]; }).filter(Boolean);
    var plan = T.fillPlan(visibleSidebarChars(), kept, only);
    if (!plan.add.length && keep.length === order.length) { toast('Nothing in the panel to draw from.'); return; }
    replaceOrder(keep.concat(plan.add), false, 'draw the ' + (T.TEAM_LABEL[team] || team) + ' again');
    var short = plan.short[team];
    toast('Drew ' + plan.add.length + ' ' + (T.TEAM_LABEL[team] || team) + (short ? '. The panel is ' + short + ' short' : '') + '.');
  }
  function removeSlug(slug) {
    if (!sel[slug]) return;
    mark('remove ' + (bySlug[slug] ? bySlug[slug].name : slug));
    delete sel[slug];
    var i = order.indexOf(slug);
    if (i !== -1) order.splice(i, 1);
    commitOrder();
    paintRow(slug);
    afterChange();
  }
  function replaceOrder(list, quiet, label) {
    if (!quiet) mark(label || 'change the roster');
    var before = order.slice();
    order = list.slice(0, SCRIPT_MAX);
    if (list.length > SCRIPT_MAX) toast('A script holds ' + SCRIPT_MAX + ' characters. The rest were left out.', 3200);
    sel = Object.create(null);
    order.forEach(function (s) { sel[s] = 1; });
    commitOrder();
    // Only the rows whose state actually flipped are repainted.
    var seen = Object.create(null);
    before.concat(order).forEach(function (s) {
      if (seen[s]) return;
      seen[s] = 1;
      paintRow(s);
    });
    afterChange();
  }

  /* Everything a change has to do, in the order of how much it matters.
     The two immediate ones are cheap; the rest waits for the clicking to
     stop. */
  function afterChange() {
    paintCounts();
    paintRandom();
    paintRoster();
    paintPicks();
    paintPanelNeeds();
    nightDirty = jinxDirty = analyseDirty = true;
    if (activeTab === 'night' || activeTab === 'jinx' || activeTab === 'analyse') ensurePane();
    if (activeTab === 'meta') { paintTextPreview(); if (idsUI) idsUI.refresh(); }
    paintJsonSoon();
    if (!$('sbx-shape').hidden) paintShape();
    settle();
  }

  var settle = debounce(function () {
    pruneOwnChars();
    paintJinxCount();
    paintCredits();
    paintJinxHints();
    syncLibrary();
  }, 200);

  /* ⚯ on the panel rows of characters jinxed with someone on the script but
     not on it themselves — the same list the Analyse tab offers to add. Only
     the rows whose mark changed are touched. */
  var hinted = Object.create(null);
  function paintJinxHints() {
    var T = window.SBTools;
    if (!T || !rosterChars) return;
    var next = Object.create(null);
    if (order.length) {
      try {
        T.analyse(rosterChars(), { allBySlug: bySlug }).suggest.forEach(function (sg) { next[sg.to.slug] = 1; });
      } catch (e) { next = Object.create(null); }
    }
    Object.keys(hinted).forEach(function (slug) {
      if (!next[slug] && rowBySlug[slug]) rowBySlug[slug].classList.remove('jx');
    });
    Object.keys(next).forEach(function (slug) {
      if (rowBySlug[slug]) rowBySlug[slug].classList.add('jx');
    });
    hinted = next;
  }

  // ══════════════════════════════════════════════════════════════════════
  //  The roster (the "Script" tab)
  // ══════════════════════════════════════════════════════════════════════
  /* "4 more" beside a team's heading in the panel, when the panel is
     grouped by team and the shape wants more of it than the script has. */
  function paintPanelNeeds() {
    var sh = shape();
    var have = window.SBTools ? window.SBTools.countTeams(rosterChars()) : null;
    [].slice.call(document.querySelectorAll('#sb-add-list .sbx-add-group[data-team]')).forEach(function (g) {
      var t = g.getAttribute('data-team');
      var el = g.querySelector('.sbx-add-groupneed');
      if (!el) return;
      var need = sh && have ? sh[t] - (have[t] || 0) : 0;
      el.textContent = need > 0 ? '· ' + need + ' more' : '';
    });
  }
  function paintCounts() {
    var counts = Object.create(null), total = 0;
    rosterChars().forEach(function (c) {
      counts[c.team] = (counts[c.team] || 0) + 1;
      total++;
    });
    var miss = missingSlugs().length;
    var all = total + miss;
    var sh = shape();
    var want = sh && window.SBTools ? window.SBTools.shapeTotal(sh) : 0;
    function state(h, w) { return w ? (h === w ? ' ok' : (h > w ? ' over' : ' under')) : ''; }
    var html = '<span class="sbx-cnt sbx-cnt-total' + state(all, want) + '">' + all + (want ? '/' + want : '') +
      '<span class="sbx-cnt-w"> character' + (all === 1 && !want ? '' : 's') + '</span></span>';
    TEAMS.forEach(function (t) {
      var h = counts[t[0]] || 0, w = sh ? sh[t[0]] : 0;
      if (!h && !w) return;
      html += '<span class="sbx-cnt' + state(h, w) + '">' + h + (w ? '/' + w : '') + ' ' + esc(t[1]) + '</span>';
    });
    $('sbx-counts').innerHTML = html;
  }

  /* The Shape popover: presets, a number per team, and Fill. */
  function paintShape() {
    var host = $('sbx-shape-body');
    var T = window.SBTools;
    if (!host || !T) return;
    var sh = shape(), key = T.shapeKey(sh), have = T.countTeams(rosterChars());
    var html = '<div class="sbx-view-presets" role="group" aria-label="Shapes">' + T.SHAPES.map(function (p) {
      return '<button type="button" class="sbx-view-preset' + (p.key === key ? ' on' : '') + '" data-shape="' +
        esc(p.key) + '" title="' + esc(p.hint) + '">' + esc(p.label) + '</button>';
    }).join('') + '</div>';
    html += '<div class="sbx-shape-grid">' + TEAMS.map(function (t) {
      var w = sh[t[0]], h = have[t[0]] || 0;
      var pct = w ? Math.min(100, Math.round(100 * h / w)) : 0;
      return '<div class="sbx-shape-row">' +
        '<span class="sbx-shape-label">' + esc(t[1]) + '</span>' +
        '<input type="number" min="0" max="99" inputmode="numeric" value="' + w + '" data-team="' + esc(t[0]) + '" aria-label="' + esc(t[1]) + ' target">' +
        '<span class="sbx-shape-bar"><span class="' + (w && h > w ? 'over' : (w && h === w ? 'ok' : '')) + '" style="width:' + pct + '%"></span></span>' +
        '<span class="sbx-shape-have">' + h + ' on it</span>' +
        '<button type="button" class="sbx-shape-die" data-reroll="' + esc(t[0]) + '" title="Draw the ' + esc(t[1]) + ' again" aria-label="Draw the ' + esc(t[1]) + ' again"' +
          (!h && !w ? ' disabled' : '') + '>' + ico('dice') + '</button>' +
      '</div>';
    }).join('') + '</div>';
    html += '<div class="sbx-view-foot">' +
      '<span class="sbx-view-hint" style="flex:1 1 200px">Random draws a whole script to this shape. Fill adds only what is missing. Both draw from what the panel is showing.</span>' +
      '<button type="button" class="sbx-b-sm" id="sbx-fill">' + ico('dice') + ' Fill the gaps</button>' +
      '</div>';
    host.innerHTML = html;
  }
  function readShapeInputs() {
    var out = {};
    [].slice.call($('sbx-shape-body').querySelectorAll('input[data-team]')).forEach(function (i) {
      out[i.getAttribute('data-team')] = Number(i.value);
    });
    return out;
  }
  function fillGaps() {
    var T = window.SBTools;
    if (!T) return;
    var plan = T.fillPlan(visibleSidebarChars(), rosterChars(), shape());
    var shortBits = Object.keys(plan.short).map(function (t) { return plan.short[t] + ' ' + T.TEAM_LABEL[t]; });
    if (!plan.add.length) {
      toast(shortBits.length ? 'Nothing in the panel fits the gaps (' + shortBits.join(', ') + ').' : 'Every team is at its target.');
      return;
    }
    replaceOrder(order.concat(plan.add), false, 'fill the gaps');
    toast('Added ' + plan.add.length + ' character' + (plan.add.length === 1 ? '' : 's') +
      (shortBits.length ? '. Short of ' + shortBits.join(', ') + ' in the panel.' : '.'));
  }

  var noteMap = {};   // the script's own notes, likewise

  /* slug -> the names it is jinxed with on this script, for the row marks. */
  function jinxMarks() {
    var map = Object.create(null);
    if (view && !view.showJinx) return map;
    scriptJinxes().forEach(function (j) {
      (map[j.a.slug] = map[j.a.slug] || []).push(j.b.name);
      (map[j.b.slug] = map[j.b.slug] || []).push(j.a.name);
    });
    return map;
  }

  /* Creator marks on names: stored on the script's meta, so publish-script
     shows the same tick and the published page and its JSON carry them too
     (PageRender.buildPageExport appends each creator's glyph). Here the
     roster draws the mark itself. View → Creator mark shows them on screen
     only, in the roster and the panel, without touching the script. */
  function nameHTML(c, panel) {
    var CS = window.CreatorSymbols;
    var on = (view && view.showMarks) || (!panel && getMeta().creatorMarks);
    if (!on || c.official || !CS) return esc(c.name);
    var credits = CS.splitCreators(c.creator);
    var marks = credits.map(function (n) { return CS.markHTMLFor(n, { noFocus: true }); }).join('');
    return esc(CS.stripCreatorMark(c.name, credits[0] || '') || c.name) + (marks ? ' ' + marks : '');
  }
  function rowHTML(c, jinxedWith, pos, len) {
    var v = view || {};
    var meta = '';
    if (v.showCreator && !c.official && c.creator) meta += '<span class="sbx-ch-by">by ' + esc(c.creator) + '</span>';
    if (v.showTags && c.tags) {
      meta += '<span class="sbx-ch-tags">' + String(c.tags).split(',').map(function (t) {
        t = t.trim();
        return t ? '<span class="sbx-tag">' + esc(t) + '</span>' : '';
      }).join('') + '</span>';
    }
    var marks = '';
    if (v.showNight) {
      if (Number(c.firstNight) > 0) marks += '<span class="sbx-ch-n" title="Acts on the first night">F</span>';
      if (Number(c.otherNight) > 0) marks += '<span class="sbx-ch-n" title="Acts on other nights">O</span>';
    }
    if (jinxedWith && jinxedWith.length) {
      marks += '<span class="sbx-ch-jx" title="Jinxed with ' + esc(jinxedWith.join(', ')) + '">' + ico('jinx') + jinxedWith.length + '</span>';
    }
    var note = (v.showNotes !== false && ownOf(noteMap, c.slug)) ? '<span class="sbx-ch-note">' + esc(noteMap[c.slug]) + '</span>' : '';
    // Name and ability are ONE paragraph, the way the character sheet
    // prints them — not a name stacked over its ability in a box.
    var arrange = v.arrange
      ? '<span class="sbx-ch-grip" title="Drag to move" aria-hidden="true">' + ico('grip') + '</span>'
      : '';
    var moves = v.arrange
      ? '<span class="sbx-ch-moves">' +
          '<button type="button" data-move="up" data-slug="' + esc(c.slug) + '"' + (pos === 0 ? ' disabled' : '') +
            ' aria-label="Move ' + esc(c.name) + ' earlier">' + ico('up') + '</button>' +
          '<button type="button" data-move="down" data-slug="' + esc(c.slug) + '"' + (pos === len - 1 ? ' disabled' : '') +
            ' aria-label="Move ' + esc(c.name) + ' later">' + ico('down') + '</button>' +
        '</span>'
      : '';
    return '<div class="sbx-ch" data-slug="' + esc(c.slug) + '">' + arrange +
      '<img class="sbx-ch-img" loading="lazy" decoding="async" src="' +
        esc(artOf(c)) + '" alt="" onerror="this.onerror=null;this.src=\'assets/logo/favicon.png\'">' +
      '<p class="sbx-ch-txt">' +
        '<a class="sbx-ch-name" href="' + esc(c.page || '#') + '"' +
          (c.own ? ' data-own-edit="' + esc(c.slug) + '" title="This script only. Edit"' : '') +
          (c.official ? ' target="_blank" rel="noopener" title="Official character. Opens the official wiki"' : '') + '>' +
          nameHTML(c) + '</a>' +
        (c.official ? '<span class="sbx-off">official' + ico('external') + '</span> ' : '') +
        marks +
        '<span class="sbx-ch-ab' + (abilityOf(c) !== (c.ability || '') ? ' edited" title="Changed for this script' : '') + '">' + esc(abilityOf(c)) + '</span>' +
        (meta ? '<span class="sbx-ch-meta">' + meta + '</span>' : '') + note +
      '</p>' + moves +
      '<span class="sbx-ch-btns">' +
        '<button type="button" class="sbx-ch-x" data-slug="' + esc(c.slug) +
          '" title="Remove" aria-label="Remove ' + esc(c.name) + '">' + ico('close') + '</button>' +
        '<button type="button" class="sbx-ch-b" data-ch-peek="' + esc(c.slug) +
          '" aria-label="More about ' + esc(c.name) + '" title="More">' + ico('more') + '</button>' +
      '</span>' +
    '</div>';
  }

  /* The roster is drawn whole on every change, which takes the button that
     was pressed with it. The focus goes to the same control: on the same
     character, else on the one now in its place. */
  var ROW_CONTROLS = ['.sbx-ch-x', '.sbx-ch-b', '[data-move="up"]', '[data-move="down"]', '.sbx-ch-name'];
  function rosterFocus(box) {
    var el = document.activeElement;
    if (!el || !box.contains(el)) return null;
    var row = el.closest('.sbx-ch');
    if (row) {
      return { slug: row.getAttribute('data-slug'), at: [].slice.call(box.querySelectorAll('.sbx-ch')).indexOf(row),
        sel: ROW_CONTROLS.filter(function (s) { return el.matches(s); })[0] };
    }
    var team = el.getAttribute('data-team-fold') || el.getAttribute('data-team');
    return { team: team, act: el.getAttribute('data-team-act') };
  }
  function giveRosterFocus(box, was) {
    if (!was) return;
    var to = null;
    if (was.sel) {
      var rows = [].slice.call(box.querySelectorAll('.sbx-ch'));
      var row = rows.filter(function (r) { return r.getAttribute('data-slug') === was.slug; })[0] || rows[Math.min(was.at, rows.length - 1)];
      if (row) {
        to = row.querySelector(was.sel);
        if (to && to.disabled) to = row.querySelector('[data-move]:not(:disabled)') || row.querySelector('.sbx-ch-x');
      }
    } else if (was.team) {
      to = [].slice.call(box.querySelectorAll(was.act ? '[data-team-act="' + was.act + '"]' : '[data-team-fold]')).filter(function (b) {
        return (b.getAttribute('data-team') || b.getAttribute('data-team-fold')) === was.team;
      })[0];
    }
    to = to || box.querySelector('[data-team-fold], .sbx-empty-acts button:not(.sbx-empty-panel)');
    if (to) to.focus({ preventScroll: true });
  }
  function paintRoster() {
    var box = $('sb-script'), was = rosterFocus(box);
    drawRoster(box);
    giveRosterFocus(box, was);
  }
  function drawRoster(box) {
    var chars = rosterChars();
    var miss = missingSlugs();
    if (!chars.length && !miss.length) {
      box.innerHTML = '<div class="sbx-empty-box">' +
        '<p>Nothing on this script yet.</p>' +
        '<p>Pick characters from the panel, draw a script at random, or start from one published on the wiki.</p>' +
        '<div class="sbx-empty-acts">' +
          '<button type="button" class="sbx-b sbx-empty-panel" data-empty="panel">' + ico('menu') + ' Open the panel</button>' +
          '<button type="button" class="sbx-b" data-empty="random">' + ico('dice') + ' Random script</button>' +
          '<button type="button" class="sbx-b" data-empty="wiki">' + ico('book') + ' Start from a wiki script</button>' +
          '<button type="button" class="sbx-b" data-empty="import">' + ico('upload') + ' Import a script</button>' +
        '</div></div>';
      return;
    }
    var jx = jinxMarks();
    var sh = shape();
    noteMap = charNotes();
    var html = '';
    TEAMS.forEach(function (t) {
      var group = chars.filter(function (c) { return teamKey(c) === t[0]; });
      if (!group.length) return;
      var head = window.SBView ? window.SBView.teamHeading(t[0], t[1], view) : t[1];
      var want = sh ? sh[t[0]] : 0;
      var tools = '<span class="sbx-team-tools">' +
        '<button type="button" data-team-act="sao" data-team="' + esc(t[0]) + '" title="Arrange the ' + esc(t[1]) + ' into Steven Approved Order">SAO</button>' +
        '<button type="button" data-team-act="reroll" data-team="' + esc(t[0]) + '" title="Draw the ' + esc(t[1]) + ' again">' + ico('dice') + '</button>' +
        '<button type="button" data-team-act="clear" data-team="' + esc(t[0]) + '" title="Take every ' + esc(t[1]) + ' off the script">' + ico('close') + '</button>' +
        '</span>';
      var folded = !!(prefs.rosterFolded && prefs.rosterFolded[t[0]]);
      html += '<div class="sbx-team' + (folded ? ' folded' : '') + '" data-team="' + esc(t[0]) + '">' +
        (head ? '<h3 class="sbx-team-head"><span class="sbx-team-label" tabindex="0" role="button" data-team-fold="' + esc(t[0]) + '" title="' +
          (folded ? 'Unfold' : 'Fold this team away') + '">' + esc(head) + ' <span' + (want && group.length > want ? ' class="over"' : '') +
          '>(' + group.length + (want ? '/' + want : '') + ')</span>' + (folded ? ' <span class="sbx-team-foldmark">' + ico('right') + '</span>' : '') + '</span>' + tools + '</h3>' : '') +
        '<div class="sbx-sheet">';
      group.forEach(function (c, i) { html += rowHTML(c, jx[c.slug], i, group.length); });
      html += '</div></div>';
    });
    if (miss.length) {
      html += '<p class="sbx-missing">' + miss.length + ' character' + (miss.length === 1 ? '' : 's') +
        ' have no page on this wiki and are kept as they are: ' +
        esc(miss.slice(0, 12).join(', ')) + (miss.length > 12 ? '…' : '') + '</p>';
    }
    box.innerHTML = html;
  }

  // ══════════════════════════════════════════════════════════════════════
  //  Per-team tools on the roster headings
  // ══════════════════════════════════════════════════════════════════════
  function teamAction(act, team) {
    var label = (window.SBTools && window.SBTools.TEAM_LABEL[team]) || team;
    if (act === 'reroll') { rerollTeam(team); return; }
    if (act === 'clear') {
      var keep = order.filter(function (s) { var c = bySlug[s]; return !c || c.team !== team; });
      if (keep.length === order.length) { toast('Nothing to take off.'); return; }
      if (!confirm('Take every ' + label + ' off this script?')) return;
      replaceOrder(keep, false, 'clear the ' + label);
      return;
    }
    var members = rosterChars().filter(function (c) { return c.team === team; });
    if (members.length < 2) return;
    if (act !== 'sao' || !window.saoCompare) return;
    members.sort(window.saoCompare);
    setTeamOrder(team, members.map(function (c) { return c.slug; }));
    toast(label + ' arranged into Steven Approved Order.');
  }

  // ══════════════════════════════════════════════════════════════════════
  //  The picks strip: pinned characters, then what was added lately
  // ══════════════════════════════════════════════════════════════════════
  var PINS_MAX = 40, RECENT_MAX = 16;
  function pins() { return Array.isArray(prefs.pins) ? prefs.pins : []; }
  function isPinned(slug) { return pins().indexOf(slug) !== -1; }
  function togglePin(slug) {
    var p = pins().slice();
    var i = p.indexOf(slug);
    if (i === -1) { p.unshift(slug); p = p.slice(0, PINS_MAX); } else p.splice(i, 1);
    prefs.pins = p;
    savePrefs();
    paintPicks();
    toast(i === -1 ? bySlug[slug].name + ' pinned to the panel.' : bySlug[slug].name + ' unpinned.');
  }
  function noteRecent(slug) {
    var r = (Array.isArray(prefs.recent) ? prefs.recent : []).filter(function (x) { return x !== slug; });
    r.unshift(slug);
    prefs.recent = r.slice(0, RECENT_MAX);
    savePrefs();
  }
  function paintPicks() {
    var host = $('sbx-picks');
    if (!host) return;
    var seen = Object.create(null), html = '';
    function one(slug, pinned) {
      var c = bySlug[slug];
      if (!c || seen[slug]) return;
      seen[slug] = 1;
      html += '<button type="button" class="sbx-pick' + (sel[slug] ? ' on' : '') + (pinned ? ' pinned' : '') +
        '" data-slug="' + esc(slug) + '" title="' + esc(c.name) + (pinned ? ' (pinned)' : '') + '" aria-label="' +
        esc(c.name) + (sel[slug] ? ', on the script' : '') + '">' +
        '<img loading="lazy" decoding="async" src="' + esc(artOf(c)) + '" alt="" onerror="this.onerror=null;this.src=\'assets/logo/favicon.png\'"></button>';
    }
    var p = pins();
    p.forEach(function (x) { one(x, true); });
    var before = html;
    (Array.isArray(prefs.recent) ? prefs.recent : []).forEach(function (x) { one(x, false); });
    if (before && html !== before) html = before + '<span class="sbx-pick-sep" aria-hidden="true"></span>' + html.slice(before.length);
    host.innerHTML = html;
  }

  // ══════════════════════════════════════════════════════════════════════
  //  Keyboard navigation in the panel (from the search box)
  // ══════════════════════════════════════════════════════════════════════
  var hiRow = null;
  function highlight(row, still) {
    if (hiRow) { hiRow.classList.remove('hi'); hiRow.removeAttribute('id'); }
    hiRow = row || null;
    if (hiRow) {
      hiRow.classList.add('hi');
      hiRow.id = 'sbx-hi';
      if (!still) hiRow.scrollIntoView({ block: 'nearest' });
      $('sb-filter').setAttribute('aria-activedescendant', 'sbx-hi');
    } else {
      $('sb-filter').removeAttribute('aria-activedescendant');
    }
  }
  function moveHighlight(dir) {
    var rows = visibleRows();
    if (!rows.length) return;
    var i = hiRow ? rows.indexOf(hiRow) : -1;
    i = i === -1 ? (dir > 0 ? 0 : rows.length - 1) : Math.max(0, Math.min(rows.length - 1, i + dir));
    highlight(rows[i]);
  }

  // ══════════════════════════════════════════════════════════════════════
  //  Arranging the roster by hand (View → Arrange)
  // ══════════════════════════════════════════════════════════════════════
  /* Moves stay inside a team — the page draws one section per team — and
     write straight into `order`, which is what the export and the published
     page read (rosterChars() is a stable team sort of it). Two ways to
     move, on purpose: drag a row (pointer events, so mouse and touch are
     one path; on a phone the drag starts from the grip so the list can
     still be scrolled with a finger), and ▲▼, which work with a keyboard
     and a screen reader. */
  function setTeamOrder(team, slugs) {
    var cur = order.slice(), next = [], placed = Object.create(null), inserted = false;
    cur.forEach(function (s) {
      var c = bySlug[s];
      if (c && c.team === team) {
        if (!inserted) {
          inserted = true;
          slugs.forEach(function (x) { if (!placed[x] && sel[x]) { next.push(x); placed[x] = 1; } });
        }
        if (!placed[s]) { next.push(s); placed[s] = 1; }
        return;
      }
      next.push(s);
    });
    if (next.join('|') === cur.join('|')) return;
    replaceOrder(next, false, 'arrange');
  }
  function moveInTeam(slug, dir) {
    var c = bySlug[slug];
    if (!c) return;
    var team = rosterChars().filter(function (x) { return x.team === c.team; }).map(function (x) { return x.slug; });
    var i = team.indexOf(slug), j = i + (dir === 'up' ? -1 : 1);
    if (i < 0 || j < 0 || j >= team.length) return;
    var t = team[i]; team[i] = team[j]; team[j] = t;
    setTeamOrder(c.team, team);
  }
  var rdrag = null;
  function wireArrange() {
    var box = $('sb-script');
    box.addEventListener('pointerdown', function (e) {
      if (!view || !view.arrange || rdrag) return;
      var row = e.target.closest && e.target.closest('.sbx-ch');
      if (!row || !row.getAttribute('data-slug')) return;
      if (e.target.closest('button, a, input')) return;
      if (e.pointerType === 'touch' && !e.target.closest('.sbx-ch-grip')) return;
      var sheet = row.parentNode;
      var rect = row.getBoundingClientRect();
      var ph = document.createElement('div');
      ph.className = 'sbx-ch sbx-ch-placeholder';
      ph.style.height = rect.height + 'px';
      sheet.insertBefore(ph, row);
      rdrag = { row: row, sheet: sheet, ph: ph, dx: e.clientX - rect.left, dy: e.clientY - rect.top, moved: false };
      row.classList.add('sbx-dragging');
      row.style.width = rect.width + 'px';
      row.style.left = rect.left + 'px';
      row.style.top = rect.top + 'px';
      box.classList.add('sbx-is-dragging');
      try { box.setPointerCapture(e.pointerId); } catch (err) { /* fine */ }
      e.preventDefault();
    });
    box.addEventListener('pointermove', function (e) {
      if (!rdrag) return;
      rdrag.moved = true;
      rdrag.row.style.left = (e.clientX - rdrag.dx) + 'px';
      rdrag.row.style.top = (e.clientY - rdrag.dy) + 'px';
      var el = document.elementFromPoint(e.clientX, e.clientY);
      var over = el && el.closest ? el.closest('.sbx-ch') : null;
      if (over && over.parentNode === rdrag.sheet && over !== rdrag.row && over !== rdrag.ph) {
        var r = over.getBoundingClientRect();
        // A grid of rows: past the row's middle — down OR across — goes after.
        var after = (e.clientY - r.top) / Math.max(1, r.height) + (e.clientX - r.left) / Math.max(1, r.width) > 1;
        rdrag.sheet.insertBefore(rdrag.ph, after ? over.nextSibling : over);
      }
      var sc = $('sbx-scroll');
      var b = sc.getBoundingClientRect();
      if (getComputedStyle(sc).overflowY !== 'visible') {
        if (e.clientY < b.top + 30) sc.scrollTop -= 10;
        else if (e.clientY > b.bottom - 30) sc.scrollTop += 10;
      } else if (e.clientY < 60) window.scrollBy(0, -10);
      else if (e.clientY > window.innerHeight - 40) window.scrollBy(0, 10);
      e.preventDefault();
    });
    function end() {
      if (!rdrag) return;
      var d = rdrag;
      rdrag = null;
      d.sheet.insertBefore(d.row, d.ph);
      d.sheet.removeChild(d.ph);
      d.row.classList.remove('sbx-dragging');
      d.row.style.width = d.row.style.left = d.row.style.top = '';
      box.classList.remove('sbx-is-dragging');
      var team = d.sheet.parentNode.getAttribute('data-team');
      var slugs = [].slice.call(d.sheet.querySelectorAll('.sbx-ch[data-slug]')).map(function (r) { return r.getAttribute('data-slug'); });
      setTeamOrder(team, slugs);
    }
    box.addEventListener('pointerup', end);
    box.addEventListener('pointercancel', end);
  }

  // ══════════════════════════════════════════════════════════════════════
  //  The add panel
  // ══════════════════════════════════════════════════════════════════════
  /* Only a few hundred rows are ever on the page. With all 3,800 the
     browser re-checked every row and icon on each change (content-visibility
     and lazy images both watch every element), and a click cost a tenth of
     a second; in Brave on a PC loading the page could hang the tab. So the
     filter box, the search and the Show select run on the character list
     (CharFilters over panelChars), and each group draws its first
     PANEL_STEP matches with a Show more button. Everything that means "what
     the panel is showing" (Random, Fill, Swap, the dice, + All shown) reads
     panelMatches(), so it still means every match, drawn or not. */
  // PANEL_BUDGET caps the whole panel, not just each group: grouped by
  // creator there are 200-odd groups, and 50 each was 2,800 rows again.
  var PANEL_STEP = 50, PANEL_MORE = 200, PANEL_BUDGET = 400;
  var panelLimit = Object.create(null);   // group key -> rows to draw
  var panelChars = [];      // every character the panel can offer
  var panelShown = null;    // the matches, filtered and sorted, or null before the box is up
  var filterCtl = null;     // the CharFilters controller
  var panelOrder = Object.create(null);   // slug -> feed position, for "Date added"
  var panelNames = Object.create(null);  // slug -> {name, ability}, folded for the search
  var panelTwins = Object.create(null);  // folded name -> {by: how many pages per creator, n}
  function indexPanel() {
    panelNames = Object.create(null);
    panelTwins = Object.create(null);
    panelChars.forEach(function (c) {
      var n = window.ToolShell.fold(c.name);
      panelNames[c.slug] = { name: n, ability: null };
      var t = panelTwins[n] || (panelTwins[n] = { n: 0, by: Object.create(null) });
      t.n++;
      t.by[c.creator || ''] = (t.by[c.creator || ''] || 0) + 1;
    });
  }
  /* Whose character it is, under the name: always when another page has the
     same name (three Accountants look alike otherwise), and the set with it
     when they are by the same person. */
  function rowBy(c) {
    if (c.official) return '';
    var t = panelTwins[(panelNames[c.slug] || {}).name] || { n: 1, by: {} };
    var twin = t.n > 1, bits = [];
    if (c.creator) bits.push('by ' + c.creator);
    if (twin && t.by[c.creator || ''] > 1) { var set = groupKeyOf(c, 'set'); if (set !== 'No set') bits.push(set); }
    return bits.length ? '<span class="sbx-add-by' + (twin ? ' twin' : '') + '">' + esc(bits.join(', ')) + '</span>' : '';
  }
  function rowMarkup(c) {
    return '<div class="sbx-add-row' + (sel[c.slug] ? ' on' : '') + '" data-team="' + esc(c.team || '') + '"' +
      ' data-slug="' + esc(c.slug || '') + '">' +
      '<div class="sbx-add-head-row">' +
        '<button type="button" class="sbx-add-item' + (sel[c.slug] ? ' on' : '') + (hinted[c.slug] ? ' jx' : '') +
          '" data-slug="' + esc(c.slug) + '" aria-pressed="' + (sel[c.slug] ? 'true' : 'false') + '">' +
          '<img class="sbx-add-thumb" loading="lazy" decoding="async" src="' +
            esc(artOf(c)) + '" alt="" onerror="this.onerror=null;this.src=\'assets/logo/favicon.png\'">' +
          // The badge sits OUTSIDE the name, which is ellipsised: inside
          // it, a long name would cut the one word saying whose character
          // this is.
          '<span class="sbx-add-txt"><span class="sbx-add-name">' + nameHTML(c, true) + '</span>' + rowBy(c) + '</span>' +
          (c.official ? '<span class="sbx-off">official</span>' : '') +
          '<span class="sbx-add-tick" aria-hidden="true">' + ico('check') + '</span>' +
        '</button>' +
        (c.ability
          ? '<button type="button" class="sbx-add-chev" aria-label="Show the ability of ' +
              esc(c.name) + '">' + ico('down') + '</button>'
          : '') +
      '</div>' +
      (c.ability ? '<div class="sbx-add-ab">' + esc(c.ability) + '</div>' : '') +
    '</div>';
  }
  /* Which group a character files under, for the filter box's Group. */
  function titleWords(s) {
    return String(s || '').replace(/[-_]+/g, ' ').replace(/\b[a-z]/g, function (m) { return m.toUpperCase(); });
  }
  function groupKeyOf(c, how) {
    if (how === 'author') {
      if (c.official) return 'Official';
      var names = window.splitCreators ? window.splitCreators(c.creator || '') : String(c.creator || '').split(',');
      var n = (names[0] || '').trim();
      return n || 'Uncredited';
    }
    if (how === 'set') {
      if (c.official) return 'Official';
      var set = String(c.appearsIn || '').trim();
      if (!set && Array.isArray(c.appearsInFrom) && c.appearsInFrom[0]) set = String(c.appearsInFrom[0].name || '');
      if (!set && typeof c.page === 'string') {
        var m = /^c\/([^/]+)\/[^/]+$/.exec(c.page);
        if (m) set = titleWords(m[1]);
      }
      return set || 'No set';
    }
    return c.team;
  }
  function panelMatches() {
    if (!panelShown) return panelChars.slice();
    return panelShown;
  }
  function computeMatches() {
    var TS = window.ToolShell;
    var q = TS.fold($('sb-filter').value);
    var ab = q && !!prefs.abilities;
    var scope = view ? view.panelScope : 'all';
    var list = panelChars.filter(function (c) {
      if (scope === 'on' && !sel[c.slug]) return false;
      if (scope === 'off' && sel[c.slug]) return false;
      if (!q) return true;
      var f = panelNames[c.slug] || (panelNames[c.slug] = { name: TS.fold(c.name), ability: null });
      if (f.name.indexOf(q) !== -1) return true;
      if (ab && f.ability === null) f.ability = TS.fold(c.ability);
      return ab && f.ability.indexOf(q) !== -1;
    });
    panelShown = filterCtl ? filterCtl.apply(list) : list;
    // The name itself, then names starting with it, ahead of the rest.
    if (q) {
      panelShown = panelShown.map(function (c, i) { return { c: c, i: i, r: Math.min(2, TS.rank(c.name, q)) }; })
        .sort(function (a, b) { return a.r - b.r || a.i - b.i; }).map(function (x) { return x.c; });
    }
    var n = panelShown.length, total = panelChars.length;
    var active = (filterCtl ? filterCtl.activeCount() : 0) + (q ? 1 : 0) + (scope !== 'all' ? 1 : 0);
    var cnt = $('sb-add-count');
    if (cnt) cnt.textContent = (!active || n === total) ? n + ' character' + (n === 1 ? '' : 's')
      : n + ' of ' + total + ' character' + (total === 1 ? '' : 's');
    return panelShown;
  }
  function panelGroups(list) {
    var how = (filterCtl && filterCtl.state.group) || 'team';
    var groups = [];
    if (how === 'none') return list.length ? [{ team: null, key: 'all', label: 'All characters', chars: list }] : [];
    if (how === 'team') {
      TEAMS.forEach(function (t) {
        var g = list.filter(function (c) { return teamKey(c) === t[0]; });
        if (g.length) groups.push({ team: t, key: t[0], label: t[1], chars: g });
      });
      return groups;
    }
    var buckets = Object.create(null);
    list.forEach(function (c) {
      var k = groupKeyOf(c, how);
      (buckets[k] = buckets[k] || []).push(c);
    });
    Object.keys(buckets).sort(function (a, b) {
      // Official and the catch-alls sink to the end; the rest alphabetical.
      var tail = { 'Official': 2, 'Uncredited': 1, 'No set': 1 };
      return (tail[a] || 0) - (tail[b] || 0) || a.localeCompare(b);
    }).forEach(function (k) {
      groups.push({ team: null, key: how + ':' + k, label: k, chars: buckets[k] });
    });
    return groups;
  }
  function renderPanel() {
    var list = $('sb-add-list');
    if (!list) return;
    var groups = panelGroups(computeMatches());
    rowBySlug = Object.create(null);
    highlight(null);
    if (!groups.length) {
      list.innerHTML = '<p class="sbx-note">' + (panelChars.length ? 'Nothing matches that.' : 'No characters found.') + '</p>';
      return;
    }
    var html = '', drawn = 0;
    groups.forEach(function (g) {
      var folded = !!(prefs.collapsed && prefs.collapsed[g.key]);
      // A group past the budget shows its heading and a Show button only,
      // until the reader asks for it.
      var lim = panelLimit[g.key] || Math.max(0, Math.min(PANEL_STEP, PANEL_BUDGET - drawn));
      html += '<div class="sbx-add-group' + (folded ? ' collapsed' : '') + '" data-group="' + esc(g.key) + '"' +
        (g.team ? ' data-team="' + esc(g.team[0]) + '"' : '') + '>' +
        '<h3 class="sbx-add-grouphead" tabindex="0" title="Fold this group away">' + esc(g.label) +
          ' <span class="sbx-add-groupcount">(' + g.chars.length + ')</span><span class="sbx-add-groupneed"></span>' +
          '<button type="button" class="sbx-add-die" data-group-random title="Add one at random from this group" aria-label="Add a random ' + esc(g.label) + '">' + ico('dice') + '</button>' +
          '<span class="sbx-add-fold" aria-hidden="true">' + ico('down') + '</span></h3>' +
        '<div class="sbx-add-rows">';
      if (!folded) {
        for (var i = 0; i < g.chars.length && i < lim; i++) { html += rowMarkup(g.chars[i]); drawn++; }
      }
      html += '</div>';
      if (!folded && g.chars.length > lim) {
        html += '<button type="button" class="sbx-b-sm sbx-add-more" data-more="' + esc(g.key) + '">' + (lim ? 'Show more' : 'Show') + ' (' + (g.chars.length - lim) + ')</button>';
      }
      html += '</div>';
    });
    list.innerHTML = html;
    [].slice.call(list.querySelectorAll('.sbx-add-item')).forEach(function (btn) {
      rowBySlug[btn.getAttribute('data-slug')] = btn;
    });
    // While a name is being typed, the row Enter would add is marked.
    var first = document.activeElement === $('sb-filter') && $('sb-filter').value.trim() && enterPick();
    if (first && rowBySlug[first.slug]) highlight(rowBySlug[first.slug].closest('.sbx-add-row'), true);
    paintPanelNeeds();
  }
  /* What Enter in the search box adds: the name typed, else a name starting
     with it, else the first row shown. */
  function enterPick() {
    var q = $('sb-filter').value;
    var top = q.trim() ? window.ToolShell.best(panelMatches(), q, function (c) { return c.name; }) : null;
    if (top && window.ToolShell.rank(top.name, q) < 4) return top;
    var row = visibleRows()[0];
    return row ? bySlug[row.getAttribute('data-slug')] : null;
  }
  // A new search, filter or Show starts every group at its first rows again.
  var panelTimer = 0;
  function filterPanel(now) {
    panelLimit = Object.create(null);
    cancelAnimationFrame(panelTimer);
    clearTimeout(searchTimer);
    searchTimer = 0;
    if (now) { renderPanel(); return; }
    panelTimer = requestAnimationFrame(renderPanel);
  }
  // Typing: once it pauses. Rows redrawn on every key would cut the box's
  // own undo up letter by letter.
  var searchTimer = 0;
  function searchSoon() {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(function () { filterPanel(true); }, 130);
  }
  function groupMatches(key) {
    var g = panelGroups(panelMatches()).filter(function (x) { return x.key === key; })[0];
    return g ? g.chars : [];
  }
  /* Called when the characters arrive or change. The filter box is put up
     again over the new list, keeping whatever the reader had chosen in it. */
  function buildAddList(done) {
    panelChars = allChars.concat(officialChars);
    panelOrder = Object.create(null);
    panelChars.forEach(function (c, i) { panelOrder[c.slug] = i; });
    indexPanel();
    mountAddFilters();
    filterPanel(true);
    if (done) done();
  }
  /* Back and a reload find the box as it was left; the filters, Sort and
     Group (not the favorite lists, which belong to whoever is logged in) are
     also kept in this browser for the next visit, as card-filters.js does.
     Asked once: the box put up again carries its own state over. */
  function keptFilters() {
    var BD = window.BotcData, CF = window.CharFilters;
    if (!BD || !BD.keep) return null;
    var kept = BD.keep('sb-panel', function () {
      return { f: filterCtl.state, q: $('sb-filter').value, open: $('sb-filter-bar').classList.contains('open') };
    }, { store: 'botc_filters_sb', stored: function (v) {
      var blank = CF.blankState(CF.config({ defaultSort: 'name' })), f = {}, same = true;
      Object.keys(blank).forEach(function (k) {
        if (k === 'fav' || k === 'creatorQuery') return;
        f[k] = v.f[k];
        if (JSON.stringify(v.f[k]) !== JSON.stringify(blank[k])) same = false;
      });
      return same ? null : { f: f };
    } });
    if (!kept || !kept.f) return null;
    if (kept.q) $('sb-filter').value = kept.q;
    if (kept.open && !$('sb-filter-bar').classList.contains('open')) $('sb-filter-toggle').click();
    return kept.f;
  }
  function mountAddFilters() {
    var CF = window.CharFilters;
    if (!CF || !$('sb-filter-bar')) return;
    var saved = filterCtl ? filterCtl.state : null;
    filterCtl = CF.mount({
      bar: $('sb-filter-bar'), toggle: $('sb-filter-toggle'), list: panelChars, label: 'Filters',
      sourceOf: function (c) { return c.official ? 'official' : 'homebrew'; },
      sourceLabels: [['homebrew', 'Homebrew'], ['official', 'Official']],
      defaultSort: 'name', groups: ['team', 'author', 'set', 'none'],
      order: function (c) { return panelOrder[c.slug] || 0; },
      onChange: function () { filterPanel(); }
    });
    filterCtl.restore(saved || keptFilters());
    var reset = $('sb-filter-bar').querySelector('#fc-reset');
    if (reset) reset.addEventListener('click', function () { $('sb-filter').value = ''; filterPanel(); });
  }

  // ══════════════════════════════════════════════════════════════════════
  //  Tabs, and the two panes that are built lazily
  // ══════════════════════════════════════════════════════════════════════
  var tabs = window.ToolShell.tabs($('sbx-tablist'), {
    panels: document.querySelectorAll('.sbx-pane'), select: showTab
  });
  function showTab(name) {
    if (tabs.names.indexOf(name) === -1) name = 'script';
    activeTab = name;
    hidePeek();
    tabs.show(name);
    scrollPaneTop();
    // Import is a way in, not a place to come back to.
    if (name !== 'import') { prefs.tab = name; savePrefs(); }
    ensurePane();
  }

  /* Open a tab at its beginning. On a wide screen that is the pane's own
     scrollbar; on a phone the DOCUMENT scrolls (see the .sbx-* media query),
     so leaving it alone would open a short pane already scrolled past its
     end — tap Night Order from half way down a long roster and you land at
     the bottom of a list of four. Only ever scrolls UP: it is putting the
     tab strip back where it sticks, never dragging the reader down the
     page. */
  function scrollPaneTop() {
    var sc = $('sbx-scroll');
    sc.scrollTop = 0;
    if (getComputedStyle(sc).overflowY !== 'visible') return;
    // .sbx-scroll is statically positioned, so its offsetTop is a stable
    // document coordinate — the tab strip's is not, because it is sticky.
    var target = sc.offsetTop - topbarHeight() - $('sbx-tabs').offsetHeight;
    var y = window.pageYOffset || document.documentElement.scrollTop || 0;
    if (y > target) window.scrollTo(0, Math.max(0, target));
  }

  /* The tab strip sticks under the top bar, whose height depends on the
     brand images and the reader's own text size — so it is measured rather
     than written down, and re-measured whenever the bar could have changed
     shape. */
  function topbarHeight() {
    var tb = document.querySelector('.topbar');
    return tb ? tb.offsetHeight : 56;
  }
  function syncTopbarHeight() {
    document.documentElement.style.setProperty('--sbx-top', topbarHeight() + 'px');
  }

  /* The night arranger and the jinx editor are only ever built for a tab the
     reader is actually looking at. Both of them rebuild their whole list, and
     doing that behind a hidden tab on every single click is most of what made
     adding a character feel broken. */
  function ensurePane() {
    if (activeTab === 'night') {
      if (!nightUI && window.NightOrderEditor) {
        nightUI = window.NightOrderEditor.mount($('sbx-night-body'), {
          getEntries: rosterChars,
          getOrder: getNightOrder,
          setOrder: setNightOrder,
          getView: nightView,
          artOf: artOf,
          onEmpty: function (empty) { $('sb-night-reset').style.display = empty ? 'none' : ''; }
        });
        nightDirty = false;
      } else if (nightUI && nightDirty) {
        nightUI.render();
        nightDirty = false;
      }
    } else if (activeTab === 'jinx') {
      if (!jinxUI && window.JinxEditor) {
        jinxUI = window.JinxEditor.mount($('sbx-jinx-body'), {
          getEntries: rosterChars,
          getEdits: getJinxEdits,
          setEdits: setJinxEdits,
          getView: function () { return { icons: !(prefs.jinx && prefs.jinx.icons === false) }; },
          artOf: artOf
        });
        jinxDirty = false;
      } else if (jinxUI && jinxDirty) {
        jinxUI.render();
        jinxDirty = false;
      }
    } else if (activeTab === 'analyse') {
      if (analyseDirty) { paintAnalysis(); analyseDirty = false; }
    } else if (activeTab === 'import') {
      wikiPick.load();
    } else if (activeTab === 'meta') {
      paintCredits();
      paintEditNote();
      paintTextPreview();
      paintJsonPreview();
      if (idsUI) idsUI.refresh();
    }
  }
  function nightView() {
    var o = prefs.night || {};
    return { reminders: o.reminders !== false, icons: true };
  }
  /* The jinxes as text, for a Discord post or a storyteller's notes. */
  function jinxText() {
    return scriptJinxes().map(function (j) { return j.a.name + ' & ' + j.b.name + ': ' + (j.text || ''); }).join('\n');
  }
  function copyPlain(text, btn, what) {
    if (!text) { toast('Nothing to copy: ' + what + '.'); return; }
    if (navigator.clipboard) {
      navigator.clipboard.writeText(text).then(function () { flash(btn, 'Copied'); },
        function () { window.prompt('Copy:', text); });
    } else { window.prompt('Copy:', text); }
  }

  // ══════════════════════════════════════════════════════════════════════
  //  The Analyse tab (the reading is SBTools.analyse; this only draws it)
  // ══════════════════════════════════════════════════════════════════════
  function paintAnalysis() {
    var host = $('sbx-analyse-body');
    var T = window.SBTools;
    if (!host || !T) return;
    var chars = rosterChars();
    if (!chars.length) {
      host.innerHTML = '<p class="sbx-empty-in">Add characters to see the analysis.</p>';
      $('sbx-tab-an-n').textContent = '';
      return;
    }
    var a = T.analyse(chars, { shape: shape(), jinxes: scriptJinxes(), allBySlug: bySlug });
    var bad = a.warnings.filter(function (w) { return w.level !== 'note'; }).length;
    $('sbx-tab-an-n').textContent = bad ? '(' + bad + ')' : '';

    function chip(n, label) { return '<span class="sbx-an-chip"><b>' + n + '</b>' + esc(label) + '</span>'; }
    var html = '<div class="sbx-an">';

    // warnings
    html += '<div class="sbx-an-sec"><h3 class="sbx-an-head">Things to check</h3>';
    if (!a.warnings.length) html += '<p class="sbx-an-empty">Nothing to flag.</p>';
    else {
      html += '<ul class="sbx-an-list">' + a.warnings.map(function (w) {
        return '<li class="' + esc(w.level) + '">' + esc(w.text) + (w.list ? '<small>' + esc(w.list.join(', ')) + '</small>' : '') + '</li>';
      }).join('') + '</ul>';
    }
    html += '</div>';

    // what the characters do
    html += '<div class="sbx-an-sec"><h3 class="sbx-an-head">What they do</h3><div class="sbx-an-chips">' +
      chip(a.night.first, 'act on the first night') + chip(a.night.other, 'act on other nights') + chip(a.night.never, 'never wake') +
      chip(a.info, 'learn things') + chip(a.misinfo, 'cause false info') + chip(a.killers, 'kill') + chip(a.protect, 'protect') +
      chip(a.jinxes, 'jinx' + (a.jinxes === 1 ? '' : 'es')) +
      '</div>';
    if (a.setup.length) html += '<p class="sbx-an-fact" style="margin-top:8px"><b>Change the setup:</b> ' + esc(a.setup.join(', ')) + '</p>';
    if (a.outsiderMods.length) html += '<p class="sbx-an-fact"><b>Change the Outsider count:</b> ' + esc(a.outsiderMods.join(', ')) + '</p>';
    html += '</div>';

    // tags
    html += '<div class="sbx-an-sec"><h3 class="sbx-an-head">Tags</h3>';
    if (!a.tags.length) html += '<p class="sbx-an-empty">No tags on these characters yet.</p>';
    else html += '<div class="sbx-an-chips">' + a.tags.slice(0, 18).map(function (t) { return chip(t.n, t.tag); }).join('') +
      (a.tags.length > 18 ? '<span class="sbx-an-chip">&hellip; ' + (a.tags.length - 18) + ' more</span>' : '') + '</div>';
    html += '</div>';

    // creators
    html += '<div class="sbx-an-sec"><h3 class="sbx-an-head">Creators</h3>';
    if (!a.creators.length) html += '<p class="sbx-an-empty">No credits yet.</p>';
    else html += '<div class="sbx-an-chips">' + a.creators.slice(0, 24).map(function (c) { return chip(c.n, c.name); }).join('') + '</div>';
    html += '</div>';

    // what is missing, and who could fill it
    var gaps = T.gapSuggestions(chars, panelMatches());
    if (gaps.length) {
      html += '<div class="sbx-an-sec wide"><h3 class="sbx-an-head">Nobody on this script&hellip;</h3>';
      gaps.forEach(function (g) {
        html += '<p class="sbx-an-fact"><b>&hellip;' + esc(g.label) + '.</b> A few from the panel who do:</p><div class="sbx-an-cands">' +
          g.candidates.map(function (c) {
            return '<span class="sbx-an-cand"><img loading="lazy" decoding="async" src="' + esc(artOf(c)) + '" alt="" onerror="this.onerror=null;this.src=\'assets/logo/favicon.png\'">' +
              '<span class="t"><strong>' + esc(c.name) + '</strong><small>' + esc(c.ability || '') + '</small></span>' +
              '<button type="button" class="sbx-b-sm" data-add="' + esc(c.slug) + '">' + ico('plus') + ' Add</button></span>';
          }).join('') + '</div>';
      });
      html += '<p class="sbx-view-hint">Drawn at random from the panel. Reopen the tab for others.</p></div>';
    }

    // jinx suggestions
    if (a.suggest.length) {
      html += '<div class="sbx-an-sec wide"><h3 class="sbx-an-head">Jinxed with someone not on this script</h3>';
      a.suggest.slice(0, 12).forEach(function (sg) {
        html += '<div class="sbx-an-sug">' +
          '<img loading="lazy" decoding="async" src="' + esc(artOf(sg.to)) + '" alt="" onerror="this.onerror=null;this.src=\'assets/logo/favicon.png\'">' +
          '<span class="t"><strong>' + esc(sg.to.name) + '</strong> with ' + esc(sg.from.name) +
          (sg.text ? '<small>' + esc(sg.text) + '</small>' : '') + '</span>' +
          '<button type="button" class="sbx-b-sm" data-add="' + esc(sg.to.slug) + '">' + ico('plus') + ' Add</button></div>';
      });
      html += '</div>';
    }
    html += '</div>';
    host.innerHTML = html;
  }

  function scriptJinxes() {
    var PR = window.PageRender;
    if (PR && PR.scriptJinxes) return PR.scriptJinxes(rosterChars(), getJinxEdits());
    return window.findScriptJinxes ? window.findScriptJinxes(rosterChars()) : [];
  }
  function paintJinxCount() {
    var n = scriptJinxes().length;
    $('sbx-tab-jinx-n').textContent = n ? '(' + n + ')' : '';
  }

  // ══════════════════════════════════════════════════════════════════════
  //  The view: how the roster is drawn (script-builder-view.js)
  // ══════════════════════════════════════════════════════════════════════
  function applyView() {
    if (!window.SBView) return;
    view = window.SBView.normalize(prefs.view);
    window.SBView.apply($('sbx'), view);
  }
  function setView(v, key) {
    prefs.view = v;
    savePrefs();
    applyView();
    var rp = key ? window.SBView.repaintFor(key) : 'roster';
    if (rp === 'roster') paintRoster();
    if (key === 'showMarks') paintPanelMarks();
    if (key === 'arrange') paintArrangeBtn();
    if (key === 'panelScope') { paintScopeSel(); filterPanel(); }
  }
  /* Arrange by hand is an editing mode, so it is a button beside Sort rather
     than a View setting; the panel's Show is a select in the panel. Both are
     still stored with the view. */
  // Marks on the panel's names, row by row: cheaper than rebuilding the panel.
  function paintPanelMarks() {
    Object.keys(rowBySlug).forEach(function (slug) {
      var n = rowBySlug[slug] && rowBySlug[slug].querySelector('.sbx-add-name');
      if (n && bySlug[slug]) n.innerHTML = nameHTML(bySlug[slug], true);
    });
  }
  function paintArrangeBtn() {
    var b = $('sbx-arrange');
    if (!b) return;
    var on = !!(view && view.arrange);
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
  }
  function paintScopeSel() {
    var sel = $('sbx-scope');
    if (sel && view) sel.value = view.panelScope;
  }
  function mountView() {
    $('sbx-arrange').addEventListener('click', function () {
      setView(Object.assign({}, view, { arrange: !(view && view.arrange) }), 'arrange');
    });
    $('sbx-scope').addEventListener('change', function () {
      setView(Object.assign({}, view, { panelScope: this.value }), 'panelScope');
    });
    paintArrangeBtn();
    paintScopeSel();
    if (!window.SBView) return;
    window.SBView.mount($('sbx-view-body'), {
      get: function () { return view; },
      set: setView
    });
  }

  // ══════════════════════════════════════════════════════════════════════
  //  Undo / redo — the roster and the details, as one stack
  // ══════════════════════════════════════════════════════════════════════
  /* Every change records the state it replaced: a click, a sort, an import,
     a library switch. A run of typing in one field is one step (markTyped),
     so Ctrl+Z takes back the sentence and not the last letter. Snapshots
     are a few hundred bytes of JSON; 80 are kept. */
  var hist = { undo: [], redo: [] };   // entries: {s, label}
  var HIST_MAX = 80;
  var typingUntil = 0;

  /* `k` says WHICH script a snapshot is of: the same through every edit, a
     new one when another script is opened, imported or started. A saved
     script gets its id a moment after it is made, and that id belongs on
     its own snapshots only: put on the one before, undoing an import wrote
     the old script over the new. */
  var openKey = uid();
  function anotherScript() { openKey = uid(); }
  function snap() { return JSON.stringify({ o: order, m: getMeta(), k: openKey }); }
  // Bookkeeping, not a step: this script's snapshots learn its new id.
  function retag(from, to) {
    [hist.undo, hist.redo].forEach(function (list) {
      list.forEach(function (e) {
        var st;
        try { st = JSON.parse(e.s); } catch (err) { return; }
        if (st.k !== openKey || ((st.m && st.m.libId) || '') !== from) return;
        st.m = st.m || {};
        st.m.libId = to;
        e.s = JSON.stringify(st);
      });
    });
  }
  /* `label` names the change ABOUT to happen ("add Zhen"), so the undo
     button can say what it takes back. */
  function mark(label) {
    var s = snap();
    var top = hist.undo[hist.undo.length - 1];
    if (top && top.s === s) return;
    hist.undo.push({ s: s, label: label || '' });
    if (hist.undo.length > HIST_MAX) hist.undo.shift();
    hist.redo.length = 0;
    typingUntil = 0;
    paintHistory();
  }
  function markTyped(label) {
    var now = Date.now();
    if (now > typingUntil) mark(label || 'typing');
    typingUntil = now + 900;
  }
  function restore(s) {
    var st;
    try { st = JSON.parse(s); } catch (e) { return; }
    openKey = (st && st.k) || uid();
    setMeta(st && st.m ? st.m : {});
    primeForm();
    replaceOrder(Array.isArray(st && st.o) ? st.o : [], true);
    paintLibrary();
    typingUntil = 0;
    paintHistory();
  }
  function undo() {
    if (!hist.undo.length) return;
    var cur = snap();
    var e = hist.undo.pop();
    if (e.s === cur && hist.undo.length) e = hist.undo.pop();
    hist.redo.push({ s: cur, label: e.label });
    restore(e.s);
    toast('Undone' + (e.label ? ': ' + e.label : ''));
  }
  function redo() {
    if (!hist.redo.length) return;
    var cur = snap();
    var e = hist.redo.pop();
    hist.undo.push({ s: cur, label: e.label });
    restore(e.s);
    toast('Redone' + (e.label ? ': ' + e.label : ''));
  }
  function paintHistory() {
    var u = $('sbx-undo'), r = $('sbx-redo');
    var lu = hist.undo.length ? hist.undo[hist.undo.length - 1].label : '';
    var lr = hist.redo.length ? hist.redo[hist.redo.length - 1].label : '';
    if (u) { u.disabled = !hist.undo.length; u.title = 'Undo' + (lu ? ': ' + lu : '') + ' (Ctrl+Z)'; }
    if (r) { r.disabled = !hist.redo.length; r.title = 'Redo' + (lr ? ': ' + lr : '') + ' (Ctrl+Y)'; }
  }

  // ══════════════════════════════════════════════════════════════════════
  //  Toasts, popovers, keyboard
  // ══════════════════════════════════════════════════════════════════════
  var toastTimer = null;
  function toast(msg, ms) {
    var el = $('sbx-toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.add('on');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.remove('on'); }, ms || 2200);
  }

  /* One popover open at a time. On a wide screen it hangs off its button;
     below 900px it is a bottom sheet over a scrim (the CSS ignores the
     inline position there). */
  var openPopId = '', openAnchor = null;
  function openPop(id, anchor) {
    if (openPopId && openPopId !== id) closePops();
    var pop = $(id);
    if (!pop) return;
    pop.hidden = false;
    openPopId = id;
    openAnchor = anchor || null;
    placePop();
    var mobile = window.innerWidth <= 900;
    $('sbx-popscrim').classList.toggle('on', mobile);
    if (mobile) document.documentElement.classList.add('sbx-locked');
    if (anchor) anchor.setAttribute('aria-expanded', 'true');
  }
  function placePop() {
    var pop = openPopId && $(openPopId);
    if (!pop) return;
    if (window.innerWidth <= 900 || !openAnchor) {
      pop.style.top = pop.style.left = pop.style.maxHeight = '';
      return;
    }
    var r = openAnchor.getBoundingClientRect();
    var top = Math.round(r.bottom + 6);
    pop.style.top = top + 'px';
    pop.style.maxHeight = Math.max(180, window.innerHeight - top - 12) + 'px';
    var w = pop.offsetWidth;
    pop.style.left = Math.round(Math.min(Math.max(8, r.right - w), window.innerWidth - w - 8)) + 'px';
  }
  function closePops() {
    if (!openPopId) return;
    var pop = $(openPopId);
    if (pop) pop.hidden = true;
    [].slice.call(document.querySelectorAll('[data-pop="' + openPopId + '"]')).forEach(function (btn) {
      btn.setAttribute('aria-expanded', 'false');
    });
    openPopId = '';
    openAnchor = null;
    $('sbx-popscrim').classList.remove('on');
    if (!$('sbx-side').classList.contains('on')) document.documentElement.classList.remove('sbx-locked');
  }
  function togglePop(id, anchor) {
    hidePeek();
    if (openPopId === id) { closePops(); return; }
    if (id === 'sbx-shape') paintShape();
    openPop(id, anchor);
  }

  function focusSearch() {
    if (window.innerWidth <= 900) showSide('chars');
    else if (prefs.side !== 'chars') showSide('chars');
    var f = $('sb-filter');
    f.focus();
    f.select();
  }

  /* The panel rows ON THE PAGE, in list order: what the arrow keys walk
     and Enter takes. panelMatches() is every match, drawn or not. */
  function visibleRows() {
    var q = '#sb-add-list .sbx-add-row';
    var scope = view ? view.panelScope : 'all';
    var out = [];
    [].slice.call(document.querySelectorAll(q)).forEach(function (row) {
      if (row.style.display === 'none') return;
      // The Show setting hides rows by CSS rather than inline style.
      if (scope === 'on' && !row.classList.contains('on')) return;
      if (scope === 'off' && row.classList.contains('on')) return;
      var group = row.closest('.sbx-add-group');
      if (group && group.style.display === 'none') return;
      out.push(row);
    });
    return out;
  }

  // ══════════════════════════════════════════════════════════════════════
  //  Copy as text
  // ══════════════════════════════════════════════════════════════════════
  var TEXT_OPTS = ['abilities', 'jinxes', 'night', 'rules', 'notes'];
  function textOpts() {
    var o = prefs.text || {};
    return {
      format: o.format || 'plain',
      abilities: o.abilities !== false, jinxes: !!o.jinxes, night: !!o.night, rules: !!o.rules, notes: !!o.notes
    };
  }
  function buildText() {
    var T = window.SBTools, PR = window.PageRender;
    if (!T) return '';
    var o = textOpts();
    var chars = withAbilities(rosterChars());
    return T.textExport(chars, getMeta(), {
      format: o.format, abilities: o.abilities, jinxes: o.jinxes, night: o.night, rules: o.rules, notes: o.notes,
      charNotes: o.notes ? charNotes() : null,
      jinxList: o.jinxes ? scriptJinxes() : [],
      nightItems: (o.night && PR && PR.nightItems) ? PR.nightItems(chars, getNightOrder()) : null
    });
  }
  function paintTextPreview() {
    var box = $('sb-text-preview');
    if (!box) return;
    var o = textOpts();
    $('sb-text-fmt').value = o.format;
    TEXT_OPTS.forEach(function (k) { $('sb-text-' + k).checked = !!o[k]; });
    box.value = order.length ? buildText() : '';
    box.placeholder = order.length ? '' : 'Add characters and the script appears here as text.';
  }
  function copyText(btn) {
    if (!notEmpty()) return;
    if (!cardReady) { withCards(function () { copyText(btn); }); return; }
    var text = buildText();
    if (navigator.clipboard) {
      navigator.clipboard.writeText(text).then(function () { flash(btn, 'Copied'); },
        function () { window.prompt('Copy the script:', text); });
    } else { window.prompt('Copy the script:', text); }
  }

  // ══════════════════════════════════════════════════════════════════════
  //  Loading a page published on this wiki
  // ══════════════════════════════════════════════════════════════════════
  /* ToolShell.wikiPicker finds the page (the list is fetched when the Import
     tab is opened). A pick fetches /api/page-json, the same export the
     page's own Download JSON button saves, and hands it to the ordinary
     importer. */
  var wikiPick = null;
  function loadFromWiki(type, key, btn) {
    if (!type || !key) return;
    if (btn) btn.classList.add('busy');
    fetch('api/page-json?type=' + encodeURIComponent(type) + '&slug=' + encodeURIComponent(key))
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.text(); })
      .then(function (text) { if (btn) btn.classList.remove('busy'); importScript(text, { wiki: true }); })
      .catch(function () { if (btn) btn.classList.remove('busy'); alert('That page could not be loaded. It may be a draft, or the wiki may be unreachable.'); });
  }
  /* A pasted link to a script or collection page on this wiki. */
  function wikiLinkIn(text) {
    var m = /\/s\/([a-z0-9-]+)/i.exec(text);
    if (m) return { type: 'script', key: m[1] };
    m = /\/collection\/([a-z0-9-]+)/i.exec(text);
    if (m) return { type: 'collection', key: m[1] };
    m = /[?&]s=([a-z0-9-]+)/i.exec(text);
    if (m) return { type: 'script', key: m[1] };
    return null;
  }

  // ══════════════════════════════════════════════════════════════════════
  //  The peek card: a character at a glance
  // ══════════════════════════════════════════════════════════════════════
  /* Hover a row for half a second (a mouse), or hold a finger on it (a
     phone), and the character is shown whole: the icon at a readable size,
     the ability, tags, when it acts, who it is jinxed with. A click still
     adds or removes — the card never gets in the way of that. */
  var peekTimer = null, peekSlug = '', peekPress = null;
  var peekSticky = false;   // opened by a button: stays until closed
  var suppressClickUntil = 0;   // the click that follows a long press
  var FINE = window.matchMedia ? window.matchMedia('(hover: hover) and (pointer: fine)') : { matches: true };

  function peekHTML(c, edit) {
    var PR = window.PageRender;
    var schema = null;
    try { if (window.buildSchema) schema = window.buildSchema(c); } catch (e) { schema = null; }
    var tags = window.SBTools ? window.SBTools.tagsOf(c) : [];
    var facts = [];
    var fn = schema ? schema.firstNight : Number(c.firstNight) || 0;
    var on = schema ? schema.otherNight : Number(c.otherNight) || 0;
    if (fn > 0 || on > 0) {
      facts.push('<b>Acts</b> ' + (fn > 0 ? 'first night' : '') + (fn > 0 && on > 0 ? ' and ' : '') + (on > 0 ? 'other nights' : ''));
    } else facts.push('<b>Never wakes</b>');
    if (schema && schema.firstNightReminder) facts.push('<b>First night:</b> ' + esc(schema.firstNightReminder));
    if (schema && schema.otherNightReminder) facts.push('<b>Other nights:</b> ' + esc(schema.otherNightReminder));
    var rem = [].concat(c.reminders || [], c.remindersGlobal || []).filter(Boolean);
    if (rem.length) facts.push('<b>Reminders:</b> ' + esc(rem.join(', ')));
    var jx = [];
    (sel[c.slug] ? scriptJinxes() : []).forEach(function (j) {
      if (j.a.slug === c.slug) jx.push(j.b.name); else if (j.b.slug === c.slug) jx.push(j.a.name);
    });
    if (!jx.length && Array.isArray(c.jinxes) && c.jinxes.length && window.resolveJinxTarget) {
      c.jinxes.forEach(function (j) {
        try { var t = window.resolveJinxTarget(j, '', c); if (t && t.name) jx.push(t.name); } catch (e) { /* skip */ }
      });
    }
    if (jx.length) facts.push('<b>Jinxed with:</b> ' + esc(jx.join(', ')));
    var cls = c.own ? 'this script only' : (!c.official && window.isPartial && window.isPartial(c)) ? 'Partial page' : ((window.isCurata && window.isCurata(c)) ? 'Curata' : '');
    var isOn = !!sel[c.slug];
    return '<button type="button" class="sbx-pop-x sbx-peek-close" data-peek-close aria-label="Close">' + ico('close') + '</button>' +
      '<div class="sbx-peek-top">' +
        '<img class="sbx-peek-img" src="' + esc(artOf(c)) + '" alt="" onerror="this.onerror=null;this.src=\'assets/logo/favicon.png\'">' +
        '<div style="min-width:0;flex:1">' +
          '<p class="sbx-peek-name">' + esc(c.name) + '</p>' +
          '<span class="sbx-peek-team ' + esc(c.team || '') + '">' + esc(c.team || '') + '</span>' +
          (c.official ? '<span class="sbx-peek-team">official</span>' : '') +
          (cls ? '<span class="sbx-peek-team">' + esc(cls) + '</span>' : '') +
          (!c.official && c.creator ? '<p class="sbx-peek-by">by ' + esc(c.creator) + '</p>' : '') +
        '</div>' +
      '</div>' +
      (edit && isOn && !c.official && !c.own
        ? '<textarea class="sbx-peek-abedit" data-peek-ab="' + esc(c.slug) + '" rows="4" maxlength="1000">' + esc(abilityOf(c)) + '</textarea>' +
          '<p class="sbx-peek-hint">Only this script changes. The wiki page keeps its own text.</p>' +
          '<div class="sbx-peek-acts">' +
            '<button type="button" class="sbx-b-sm" data-peek-absave="' + esc(c.slug) + '">' + ico('check') + ' Save</button>' +
            (abilityOf(c) !== (c.ability || '') ? '<button type="button" class="sbx-b-sm" data-peek-abreset="' + esc(c.slug) + '">Use the wiki\'s text</button>' : '') +
          '</div>'
        : '<p class="sbx-peek-ab">' + esc(abilityOf(c) || '(no ability text)') +
          (abilityOf(c) !== (c.ability || '') ? ' <span class="sbx-peek-edited">(changed for this script)</span>' : '') + '</p>') +
      (tags.length ? '<p class="sbx-peek-facts" style="margin-top:6px">' + tags.map(function (t) { return '<span class="sbx-tag">' + esc(t) + '</span>'; }).join('') + '</p>' : '') +
      '<p class="sbx-peek-facts">' + facts.join('<br>') + '</p>' +
      (isOn ? '<textarea class="sbx-peek-note" data-peek-note="' + esc(c.slug) + '" rows="2" maxlength="500" placeholder="A note about ' + esc(c.name) + ' on this script: a bluff, a ruling, a reminder.">' + esc(charNotes()[c.slug] || '') + '</textarea>' : '') +
      '<div class="sbx-peek-acts">' +
        '<button type="button" class="sbx-b-sm" data-peek-toggle="' + esc(c.slug) + '">' + (isOn ? ico('close') + ' Remove from script' : ico('plus') + ' Add to script') + '</button>' +
        (isOn && !c.own ? '<button type="button" class="sbx-b-sm" data-peek-swap="' + esc(c.slug) + '">' + ico('dice') + ' Swap for another ' + esc(c.team || 'character') + '</button>' : '') +
        (isOn && c.own ? '<button type="button" class="sbx-b-sm" data-peek-own="' + esc(c.slug) + '">' + ico('cog') + ' Edit</button>' : '') +
        (isOn && !c.official && !c.own && !edit ? '<button type="button" class="sbx-b-sm" data-peek-abopen="' + esc(c.slug) + '">' + ico('cog') + ' Edit ability</button>' : '') +
        '<button type="button" class="sbx-b-sm" data-peek-pin="' + esc(c.slug) + '">' + (isPinned(c.slug) ? ico('pin', { fill: true }) + ' Unpin' : ico('pin') + ' Pin to the panel') + '</button>' +
        (c.page ? '<a href="' + esc(c.page) + '" target="_blank" rel="noopener">Open page' + ico('external') + '</a>' : '') +
      '</div>';
  }
  function showPeek(slug, x, y, edit) {
    var c = bySlug[slug];
    var pop = $('sbx-peek');
    if (!c || !pop || openPopId) return;
    peekSlug = slug;
    pop.innerHTML = peekHTML(c, edit);
    pop.hidden = false;
    var ab = pop.querySelector('[data-peek-ab]');
    if (ab) ab.focus();
    var mobile = window.innerWidth <= 900;
    if (mobile) {
      pop.style.top = pop.style.left = '';
      $('sbx-popscrim').classList.add('on');
      document.documentElement.classList.add('sbx-locked');
      return;
    }
    var w = pop.offsetWidth, h = pop.offsetHeight;
    var left = x + 18, top = y + 14;
    if (left + w > window.innerWidth - 8) left = Math.max(8, x - w - 18);
    if (top + h > window.innerHeight - 8) top = Math.max(8, window.innerHeight - h - 8);
    pop.style.left = Math.round(left) + 'px';
    pop.style.top = Math.round(top) + 'px';
  }
  function hidePeek() {
    if (peekTimer) { clearTimeout(peekTimer); peekTimer = null; }
    var pop = $('sbx-peek');
    peekSticky = false;
    if (!pop || pop.hidden) { peekSlug = ''; return; }
    var ta = pop.querySelector('[data-peek-note]');
    if (ta && ta.value.trim() !== (charNotes()[ta.getAttribute('data-peek-note')] || '')) setCharNote(ta.getAttribute('data-peek-note'), ta.value);
    var ab = pop.querySelector('[data-peek-ab]');
    if (ab) setAbility(ab.getAttribute('data-peek-ab'), ab.value);
    pop.hidden = true;
    peekSlug = '';
    if (!openPopId) {
      $('sbx-popscrim').classList.remove('on');
      if (!$('sbx-side').classList.contains('on')) document.documentElement.classList.remove('sbx-locked');
    }
  }
  function slugUnder(target) {
    var el = target && target.closest ? (target.closest('.sbx-add-item') || target.closest('.sbx-ch')) : null;
    return el ? el.getAttribute('data-slug') : '';
  }
  function wirePeek(list) {
    // hover, with a mouse
    list.addEventListener('mouseover', function (e) {
      if (!FINE.matches) return;
      var slug = slugUnder(e.target);
      if (!slug || slug === peekSlug) return;
      if (peekTimer) clearTimeout(peekTimer);
      var x = e.clientX, y = e.clientY;
      peekTimer = setTimeout(function () { peekTimer = null; showPeek(slug, x, y); }, 520);
    });
    list.addEventListener('mouseout', function (e) {
      if (!FINE.matches || peekSticky) return;
      var to = e.relatedTarget;
      if (to && to.closest && (to.closest('#sbx-peek') || slugUnder(to) === peekSlug)) return;
      hidePeek();
    });
    // a long press, with a finger
    list.addEventListener('pointerdown', function (e) {
      if (e.pointerType !== 'touch') return;
      var slug = slugUnder(e.target);
      if (!slug) return;
      peekPress = { slug: slug, x: e.clientX, y: e.clientY, t: setTimeout(function () {
        peekPress = null;
        // The click that comes with lifting the finger is not a tap.
        suppressClickUntil = Infinity;
        showPeek(slug, e.clientX, e.clientY);
      }, 550) };
    });
    function cancelPress(e) {
      if (suppressClickUntil === Infinity && (e.type === 'pointerup' || e.type === 'pointercancel')) {
        suppressClickUntil = Date.now() + 350;
      }
      if (!peekPress) return;
      if (e.type === 'pointermove' && Math.hypot(e.clientX - peekPress.x, e.clientY - peekPress.y) < 10) return;
      clearTimeout(peekPress.t);
      peekPress = null;
    }
    list.addEventListener('pointermove', cancelPress);
    list.addEventListener('pointerup', cancelPress);
    list.addEventListener('pointercancel', cancelPress);
    // Long-press must not also open the browser's own menu on the row.
    list.addEventListener('contextmenu', function (e) { if (peekPress || peekSlug) e.preventDefault(); });
  }
  // Scroll does not bubble, so one capturing listener covers both panes.
  document.addEventListener('scroll', function (e) {
    if (peekSlug && FINE.matches && !(e.target.closest && e.target.closest('#sbx-peek'))) hidePeek();
  }, true);

  // ══════════════════════════════════════════════════════════════════════
  //  The credits Fabled
  // ══════════════════════════════════════════════════════════════════════
  function creditsDetailed() {
    try { return localStorage.getItem(CREDITS_KEY) === '1'; } catch (e) { return false; }
  }
  function creditsFabled() {
    if (!window.buildCreditsFabled) return null;
    return window.buildCreditsFabled(rosterChars(), { detailed: creditsDetailed() });
  }
  function paintCredits() {
    var box = $('sb-credits-text');
    if (!box) return;
    var f = creditsFabled();
    box.textContent = f ? f.ability : '';
  }

  // ══════════════════════════════════════════════════════════════════════
  //  Export / import / share / print
  // ══════════════════════════════════════════════════════════════════════
  /* Built by PageRender.buildPageExport, the same call the published script
     page's JSON box makes, so what you download here and what a reader
     downloads there cannot drift apart. The one thing only the builder adds
     is the credits Fabled — a published page's JSON is its author's own
     script and never carries the wiki's signature. */
  function buildExport(forFancy) {
    var m = getMeta();
    // Logo and background typed in Export win over a published page's own.
    var sc = m.exportBg ? Object.assign({}, m, { theme: Object.assign({}, m.theme, { background: m.exportBg }) }) : m;
    return window.PageRender.buildPageExport(
      (m.name || '').trim() || 'My Homebrew Script',
      (m.author || '').trim(), m.exportLogo || m.logo || m.header || '', withAbilities(rosterChars()), sc,
      { credits: creditsFabled(), nightMore: forFancy });
  }
  /* What Download and Copy write. */
  function paintJsonPreview() {
    var d = $('sb-json-details'), box = $('sb-json-preview');
    if (!d || !box || !d.open) return;
    box.value = !order.length ? '' : (cardReady ? buildExport() : 'Loading the character details…');
    box.placeholder = order.length ? '' : 'Add characters and the JSON appears here.';
  }
  var paintJsonSoon = debounce(paintJsonPreview, 120);
  var idsUI = null;
  function mountIds() {
    if (!window.ExportIdsEditor) return;
    idsUI = window.ExportIdsEditor.mount($('sb-ids-body'), {
      getRoster: rosterChars,
      getSample: function () {
        var r = rosterChars();
        for (var i = 0; i < r.length; i++) if (!r[i].official) return r[i];
        return null;
      },
      // A published script's ids are qualified by its slug; before that, by
      // the name, which is what buildPageExport reads off the meta too.
      getSet: function () { var m = getMeta(); return m.editSlug || (m.name || '').trim(); },
      onChange: function (v) {
        patchMeta(function (m) { if (v) m.exportIds = v; else delete m.exportIds; }, 'typed');
        paintJsonSoon();
      }
    });
  }
  function fileName() {
    var n = (getMeta().name || 'homebrew-script').trim()
      .replace(/[^a-z0-9]+/gi, '-').replace(/^-+|-+$/g, '').toLowerCase();
    return (n || 'homebrew-script') + '.json';
  }
  function download(name, text, mime) {
    var url = URL.createObjectURL(new Blob([text], { type: mime || 'application/json' }));
    var a = document.createElement('a');
    a.href = url; a.download = name;
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }
  /* The buttons carry an SVG beside their label, so the "Copied" flash has
     to put back the MARKUP it replaced — textContent would restore the words
     and drop the icon for good. */
  function flash(btn, text) {
    if (!btn || btn._flash) return;
    var was = btn.innerHTML;
    btn._flash = true;
    btn.innerHTML = ico('check') + ' ' + esc(text);
    setTimeout(function () { btn.innerHTML = was; btn._flash = false; }, 1500);
  }
  function notEmpty() {
    if (order.length) return true;
    alert('Add a character first.');
    return false;
  }

  function doExport() { if (notEmpty()) withCards(function () { download(fileName(), buildExport()); }); }
  function doCopy(btn) {
    if (!notEmpty()) return;
    if (!cardReady) { withCards(function () { doCopy(btn); }); return; }
    var text = buildExport();
    if (navigator.clipboard) {
      navigator.clipboard.writeText(text).then(function () { flash(btn, 'Copied'); },
        function () { window.prompt('Copy the script JSON:', text); });
    } else { window.prompt('Copy the script JSON:', text); }
  }

  /* Share links stay compatible with the ones a published /s/ page makes
     ({n, a, c}); `m` is this page's own addition and every reader of a link
     without it still works. */
  /* A share link is for players by default: the Storyteller notes and the
     notes on characters only go in when "Include notes" is ticked. */
  var SHARE_KEYS = ['hideTitle', 'grimoire', 'creatorMarks', 'exportIds', 'almanac', 'bootlegger', 'exportLogo', 'exportBg', 'nightOrder', 'jinxEdits', 'shape', 'abilities', 'ownChars'];
  function shareNotes() { var b = $('sb-share-notes'); return !!(b && b.checked); }
  function paintShareWhat() {
    var el = $('sb-share-what');
    if (el) el.textContent = shareNotes() ? 'The share link includes your notes.' : 'The share link leaves out your notes.';
  }
  function encodeShare() {
    var m = getMeta();
    var extra = {};
    SHARE_KEYS.concat(shareNotes() ? ['notes', 'charNotes'] : []).forEach(function (k) {
      if (m[k] != null && m[k] !== '' && m[k] !== false) extra[k] = m[k];
    });
    var payload = { n: m.name || '', a: m.author || '', c: order.slice() };
    if (Object.keys(extra).length) payload.m = extra;
    return btoa(unescape(encodeURIComponent(JSON.stringify(payload))))
      .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  function decodeShare(s) {
    s = String(s).replace(/-/g, '+').replace(/_/g, '/');
    while (s.length % 4) s += '=';
    return JSON.parse(decodeURIComponent(escape(atob(s))));
  }
  function doShare(btn) {
    if (!notEmpty()) return;
    var link = SITE_ROOT + 'script?share=' + encodeShare();
    // Chat apps and some browsers cut a very long address short.
    if (link.length > 8000) toast('This link is long and may not open everywhere. Download JSON is safer.', 4500);
    if (navigator.clipboard) {
      navigator.clipboard.writeText(link).then(function () { flash(btn, 'Link copied'); },
        function () { window.prompt('Copy this link:', link); });
    } else { window.prompt('Copy this link:', link); }
  }

  /* There WAS a print sheet here — its own window, options for icons,
     team colours, one or two columns. It is gone: Fancy Scripts presses the
     same script into the official parchment sheet, with the night order and
     the jinx page, and exports it as PNG or PDF, so the wiki had two answers
     to "print this" and the worse one was the one on the button. The reader
     who wants the script on paper goes through doFancy(); the reader who
     wants it on screen has View → Columns → 2, which is the
     printed flow without leaving the page. */
  function doFancy() {
    if (!notEmpty()) return;
    if (!cardReady) { withCards(doFancy); return; }
    syncLibrary();
    var m = getMeta();
    // The id the sheet hands back. A script My Scripts could not take (it
    // is full) gets one of its own, kept on the meta so the return trip
    // still finds it.
    var hid = m.libId || m.handoffId;
    if (!hid) { hid = uid(); patchMeta(function (mm) { mm.handoffId = hid; }, 'silent'); }
    try { localStorage.setItem(session.key('botc_fancy_incoming'), JSON.stringify({ id: hid, script: JSON.parse(buildExport(true)) })); }
    catch (e) { alert('Could not open Fancy Scripts. The browser blocked storage.'); return; }
    window.open('fancyscripts?from=builder', '_blank');
  }

  // The Grimoire reads this browser's open script and keeps its own copy.
  function doGrimoire() {
    if (!notEmpty()) return;
    syncLibrary();
    window.open('grimoire?from=builder', '_blank');
  }

  // ── import ─────────────────────────────────────────────────────────────
  /* A script entry names its character by id, and 166 names on this wiki
     belong to more than one page, so the id alone used to land on whichever
     page was registered last. Now:
       - a bare id ("spy") is how the schema names an OFFICIAL character, so
         the official one wins it;
       - an object entry carrying the official ability is the official
         character (a page here with the very same ability is a copy of it);
       - otherwise, among the pages answering to its id or name, the one with
         the same ability wins, then one in the set the file is named after,
         then an exact jsonId or identity. */
  function importIndex() {
    var byKey = Object.create(null), exact = Object.create(null), off = Object.create(null);
    function add(m, k, c) { if (k) (m[k] = m[k] || []).push(c); }
    allChars.forEach(function (c) {
      add(byKey, slugify(c.name), c);
      if (c.jsonId) add(exact, slugify(c.jsonId), c);
      add(exact, slugify(c.slug), c);
    });
    officialChars.forEach(function (c) {
      off[c.slug.replace(/^off-/, '')] = c;
      if (!off[slugify(c.name)]) off[slugify(c.name)] = c;
    });
    return { byKey: byKey, exact: exact, off: off };
  }
  /* -> {slug, how}: how is 'official', 'same' (the ability matched) or
     'name' (no ability to compare, so the name decided). `used` holds the
     slugs earlier entries took: two entries never land on one page. An
     object entry WITH an ability that no page answering to it shares (in
     ability and team) matches nothing, so it is kept as written. */
  function matchEntry(entry, ix, setName, used) {
    var abilityKey = window.OfficialRoles ? window.OfficialRoles.abilityKey : slugify;
    used = used || Object.create(null);
    var free = function (c) { return c && !used[c.slug]; };
    if (typeof entry === 'string') {
      var k = slugify(entry), o = ix.off[k];
      if (o) return { slug: o.slug, how: 'official' };
      var first = (ix.exact[k] || ix.byKey[k] || []).filter(free)[0];
      return first ? { slug: first.slug, how: 'name' } : { slug: '' };
    }
    var key = slugify(entry.id), nameKey = slugify(entry.name);
    var ab = entry.ability ? abilityKey(entry.ability) : '';
    var team = entry.team === 'traveler' ? 'traveller' : String(entry.team || '').toLowerCase();
    var teamOk = function (c) { return !team || teamKey(c) === team; };
    var exact = ix.exact[key] || [];
    var cands = [];
    exact.concat(ix.byKey[key] || [], ix.byKey[nameKey] || []).forEach(function (c) {
      if (cands.indexOf(c) === -1 && free(c) && teamOk(c)) cands.push(c);
    });
    var official = ix.off[key] || ix.off[nameKey];
    if (official && ab && abilityKey(official.ability) === ab) return { slug: official.slug, how: 'official' };
    if (official && !ab && teamOk(official)) return { slug: official.slug, how: 'official' };
    var pool = ab ? cands.filter(function (c) { return abilityKey(c.ability) === ab; }) : cands;
    if (!pool.length) return { slug: '' };
    var inSet = setName ? pool.filter(function (c) { return slugify(c.appearsIn) === slugify(setName); }) : [];
    var hit = pool.filter(function (c) { return exact.indexOf(c) !== -1; });
    var pick = inSet[0] || hit[0] || pool[0];
    return { slug: pick.slug, how: ab ? 'same' : 'name' };
  }

  /* The import's two questions in one dialog with real buttons. They were
     two confirm() boxes where Cancel meant "add to it" and "let the wiki
     build the JSON": the button that reads as stop did something instead. */
  function importChoices(hasScript, wiki) {
    // A page of this wiki into an empty builder: nothing to ask.
    if (wiki && !hasScript) return Promise.resolve({ add: false, keepJson: false });
    return new Promise(function (resolve) {
      var d = document.createElement('dialog');
      d.className = 'sbx-dlg';
      d.innerHTML = '<h3 class="sbx-pop-title">Import this script</h3>' +
        (hasScript
          ? '<label class="sbx-dlg-opt"><input type="radio" name="sbx-imp" value="replace" checked> Replace the script you have open</label>' +
            '<label class="sbx-dlg-opt"><input type="radio" name="sbx-imp" value="add"> Add these characters to it</label>'
          : '') +
        '<label class="sbx-dlg-opt" id="sbx-imp-json-row"' + (wiki ? ' hidden' : '') + '><input type="checkbox" id="sbx-imp-json"> <span>Use this file as the script\'s JSON' +
          '<small>When you publish, the page\'s JSON is exactly this file.</small></span></label>' +
        '<div class="sbx-dlg-btns"><button type="button" class="sbx-b-sm" data-v="cancel">Cancel</button>' +
        '<button type="button" class="sbx-b-sm sbx-dlg-go" data-v="ok">Import</button></div>';
      document.body.appendChild(d);
      function addOn() { var a = d.querySelector('input[value=add]'); return !!(a && a.checked); }
      d.addEventListener('change', function () { d.querySelector('#sbx-imp-json-row').hidden = !!wiki || addOn(); });
      function done(v) {
        var out = v === 'ok' ? { add: addOn(), keepJson: d.querySelector('#sbx-imp-json').checked } : null;
        d.close(); d.remove(); resolve(out);
      }
      d.addEventListener('click', function (e) {
        var b = e.target.closest('button[data-v]');
        if (b) done(b.getAttribute('data-v'));
      });
      d.addEventListener('cancel', function (e) { e.preventDefault(); done('cancel'); });
      d.showModal();
    });
  }

  /* The file's _meta onto a script's meta. `inPlace` is the return trip
     from Fancy Scripts onto the script it came from: what the export
     filled in by itself (the default name, the logo the page already has)
     does not overwrite anything. */
  function fileMetaInto(m, meta, slugOfId, inPlace) {
    if (!meta) return;
    var sameImg = function (a, b) { return !!a && !!b && (a === b || a.indexOf(String(b).replace(/^(\.\.\/|\/)+/, '')) !== -1); };
    if (meta.name && !(inPlace && meta.name === 'My Homebrew Script' && !(m.name || '').trim())) m.name = String(meta.name).slice(0, 90);
    if (meta.author) m.author = String(meta.author).slice(0, 70);
    if (meta.hideTitle) m.hideTitle = true; else if (inPlace) delete m.hideTitle;
    if (meta.almanac) m.almanac = String(meta.almanac).slice(0, 300);
    var logo = String(meta.logo || ''), bg = String(meta.background || '');
    if (/^https:\/\//i.test(logo) && !(inPlace && sameImg(logo, m.exportLogo || m.logo || m.header))) m.exportLogo = logo.slice(0, 500);
    if (/^https:\/\//i.test(bg) && !(inPlace && sameImg(bg, m.exportBg || (m.theme && m.theme.background)))) m.exportBg = bg.slice(0, 500);
    if (Array.isArray(meta.bootlegger)) m.bootlegger = meta.bootlegger.slice(0, 20).map(String);
    // The file's own night order (an export writes one when it was
    // arranged by hand) comes back as the arranged order.
    var night = {};
    [['first', 'firstNight'], ['other', 'otherNight']].forEach(function (p) {
      if (!Array.isArray(meta[p[1]])) return;
      var list = meta[p[1]].map(function (nid) {
        // 'id#2' is a character's second action (Fancy Scripts hands it back).
        var part = /^(.*?)(#\d+)?$/.exec(String(nid).toLowerCase()), k = part[1];
        return /^(dusk|minioninfo|demoninfo|dawn)$/.test(k) ? '@' + k : slugOfId[k] && slugOfId[k] + (part[2] || '');
      }).filter(Boolean);
      if (list.length) night[p[0]] = window.PageRender.nightKeys(list);
    });
    if (night.first || night.other) m.nightOrder = night;
  }

  /* The script a hand-back names (see applyIncoming): the one open here,
     or a saved one. null when there is none. */
  function handbackTarget(id) {
    if (!id) return null;
    var cur = getMeta();
    if (cur.libId === id || cur.handoffId === id) return { open: true, meta: cur, chars: order.slice() };
    var e = libEntry(id);
    return e ? { open: false, entry: e, meta: JSON.parse(JSON.stringify(e.meta || {})), chars: (e.chars || []).slice() } : null;
  }
  /* What Fancy Scripts hands back: {v: 2, id, script}, or (older) the
     script itself. With an id this builder knows, the roster goes back
     onto THAT script, as one undoable step; otherwise it is an import. */
  function applyIncoming(raw) {
    var obj;
    try { obj = JSON.parse(raw); } catch (e) { importScript(raw); return; }
    if (obj && !Array.isArray(obj) && obj.v === 2 && Array.isArray(obj.script)) {
      var id = obj.id ? String(obj.id) : '';
      var text = JSON.stringify(obj.script);
      if (handbackTarget(id)) importScript(text, { into: id });
      else importScript(text);
      return;
    }
    importScript(raw);
  }

  function importScript(text, opts) {
    opts = opts || {};
    var target = opts.into ? handbackTarget(opts.into) : null;
    var data;
    try { data = JSON.parse(text); } catch (e) { alert('That is not valid JSON.'); return; }
    if (!Array.isArray(data)) { alert('Not a script file. Expected the official script JSON, which is an array.'); return; }
    var ix = importIndex();
    var meta = data.filter(function (e) { return e && e.id === '_meta'; })[0] || null;
    var setName = meta && meta.name;
    var slugs = [], missing = [], twice = [], byName = [], made = {}, slugOfId = Object.create(null);
    var used = Object.create(null), seenIds = Object.create(null);
    // On the way back from Fancy Scripts the script's own roster is asked
    // first, so a character with this script's own ability (or one made
    // for this script) comes back as itself.
    var abKey = window.OfficialRoles ? window.OfficialRoles.abilityKey : slugify;
    var prefer = !target ? [] : target.chars.map(function (sl) {
      var own = target.meta.ownChars && target.meta.ownChars[sl];
      var c = own ? ownEntry(own) : bySlug[sl];
      if (!c) return null;
      var ab = (!c.official && target.meta.abilities && typeof target.meta.abilities[sl] === 'string') ? target.meta.abilities[sl] : c.ability;
      return { slug: sl, name: c.name || '', ab: ab || '', official: sl.indexOf('off-') === 0 };
    }).filter(Boolean);
    function preferMatch(entry) {
      if (!prefer.length) return '';
      var hit = null;
      if (typeof entry === 'string') {
        var k = slugify(entry);
        prefer.some(function (c) { if (!used[c.slug] && c.official && slugify(c.slug.replace(/^off-/, '')) === k) { hit = c; return true; } return false; });
      } else {
        var ab = entry.ability ? abKey(entry.ability) : '', nk = slugify(entry.name), ik = slugify(entry.id);
        prefer.some(function (c) {
          if (used[c.slug] || !(slugify(c.name) === nk || slugify(c.slug) === ik)) return false;
          if (ab && abKey(c.ab) !== ab) return false;
          hit = c; return true;
        });
      }
      return hit ? hit.slug : '';
    }
    data.forEach(function (entry) {
      var id = (typeof entry === 'string') ? entry : (entry && entry.id);
      if (!id || id === '_meta') return;
      // Our own credits Fabled is rebuilt on every export, so a script this
      // builder wrote must not come back reported as unrecognised.
      if (slugify(id) === (window.CREDITS_FABLED_ID || 'botchomebrewwiki')) return;
      var label = (entry && entry.name) || id;
      var idKey = String(id).toLowerCase();
      if (seenIds[idKey]) { twice.push(label); return; }
      seenIds[idKey] = 1;
      var whole = entry && typeof entry === 'object' && entry.name && entry.ability;
      var pre = preferMatch(entry);
      var res = pre ? { slug: pre, how: 'same' } : matchEntry(entry, ix, setName, used);
      // The same official character listed twice under two ids
      if (res.slug && used[res.slug]) { twice.push(label); return; }
      if (res.slug) {
        used[res.slug] = 1;
        slugs.push(res.slug);
        slugOfId[idKey] = res.slug;
        var page = bySlug[res.slug];
        if (res.how === 'name' && page && !page.official) byName.push(label + (page.name && page.name !== label ? ' (as ' + page.name + ')' : ''));
      } else if (whole) {
        // A character the file carries whole and this wiki has no page for
        // (or a different one under that name): it comes in as one of this
        // script's own, with its own ability and team.
        var s2 = OWN_PREFIX + uid();
        made[s2] = ownEntry(entry);
        slugs.push(s2);
        slugOfId[idKey] = s2;
      } else { missing.push(label); }
    });
    if (!slugs.length) { alert('None of the characters in that script are on this wiki.'); return; }
    var madeN = Object.keys(made).length;

    function report(msg) {
      var notes = [];
      function list(a) { return a.slice(0, 10).join(', ') + (a.length > 10 ? '…' : ''); }
      if (byName.length) notes.push('Matched to a wiki page by name only (' + byName.length + '): ' + list(byName));
      if (missing.length) notes.push('Skipped, not on this wiki (' + missing.length + '): ' + list(missing));
      if (twice.length) notes.push('Skipped, listed twice (' + twice.length + '): ' + list(twice));
      if (notes.length) alert(msg + '\n\n' + notes.join('\n\n'));
      else toast(msg);
    }

    if (target) {
      if (slugs.length > SCRIPT_MAX) { alert('A script holds ' + SCRIPT_MAX + ' characters. Nothing was changed.'); return; }
      if (!target.open) syncLibrary();       // keep whatever is open
      mark('update from Fancy Scripts');
      var tm = target.meta;
      if (!target.open) {
        anotherScript();
        tm.libId = target.entry.id;
        noteSeen(tm.libId, contentKey(target.entry.chars, target.entry.meta));
      }
      fileMetaInto(tm, meta, slugOfId, true);
      var keepOwn = {};
      slugs.forEach(function (sl) {
        if (made[sl]) keepOwn[sl] = made[sl];
        else if (tm.ownChars && tm.ownChars[sl]) keepOwn[sl] = tm.ownChars[sl];
      });
      if (Object.keys(keepOwn).length) tm.ownChars = keepOwn; else delete tm.ownChars;
      setMeta(tm);
      primeForm();
      replaceOrder(slugs, true);
      paintLibrary();
      report('Updated ' + ((tm.name || '').trim() || 'the script') + ' from Fancy Scripts.');
      return;
    }

    importChoices(order.length > 0, !!opts.wiki).then(function (choice) {
      if (!choice) return;
      var replace = !choice.add;
      var next = replace ? [] : order.slice();
      var added = slugs.filter(function (s) { return next.indexOf(s) === -1; });
      if (next.length + added.length > SCRIPT_MAX) {
        alert('A script holds ' + SCRIPT_MAX + ' characters. Nothing was imported.');
        return;
      }
      next = next.concat(added);

      mark('import');
      if (replace) {
        // Whatever is being replaced goes to its saved copy first: the import
        // clears libId below, so nothing after this point can write over it.
        syncLibrary();
        // A different script is a different script: its name, its author and
        // its official-app options come with it, and it is NOT an edit of
        // whatever published page happened to be open before.
        anotherScript();
        var m = {};
        fileMetaInto(m, meta, slugOfId, false);
        // A new script may keep the file itself as its JSON: publish-script's
        // Custom JSON box, which the published page's JSON box and download
        // then give instead of the wiki-built one.
        if (choice.keepJson) m.customJson = text;
        if (madeN) m.ownChars = made;
        setMeta(m);
        primeForm();
      } else if (madeN) {
        var m2 = getMeta();
        m2.ownChars = Object.assign({}, ownChars(m2), made);
        setMeta(m2);
      }
      replaceOrder(next, true);
      showTab('script');

      var offCount = added.filter(function (s) { return s.indexOf('off-') === 0; }).length;
      report('Imported ' + added.length + ' character' + (added.length === 1 ? '' : 's') +
        (offCount ? ' (' + offCount + ' official)' : '') + '.' +
        (madeN ? ' ' + madeN + ' kept as written, on this script only.' : ''));
    });
  }

  // ══════════════════════════════════════════════════════════════════════
  //  My Scripts — up to 50, kept in this browser and on the account
  // ══════════════════════════════════════════════════════════════════════
  function getLib() {
    var a = readJSON(LIB_KEY, []);
    return Array.isArray(a) ? a : [];
  }
  /* Every write goes through here. An entry rebuilt from scratch (snapshot)
     keeps the account's stamps of the entry it replaces, and a logged-in
     list is sent to the account a moment after it changes. */
  function setLib(a) {
    var before = Object.create(null);
    getLib().forEach(function (e) { if (e && e.id) before[e.id] = e; });
    a.forEach(function (e) {
      var o = e && before[e.id];
      if (o && e.saved == null && o.saved != null) { e.saved = o.saved; e.syncedUpdated = o.syncedUpdated; }
    });
    writeJSON(LIB_KEY, a);
    cloudSoon();
  }

  /* ── the account copy (/api/my-scripts) ──
     The browser's list is still what the page works from, so it is quick and
     works logged out. Logged in, each entry also carries `saved` (the
     account's stamp for the version it last agreed on) and `syncedUpdated`
     (the edit time that version had); an entry whose `updated` has moved
     since is sent. The server keeps both when two devices disagree, and says
     so, and the list is read again. */
  var cloud = { user: '', timer: 0, busy: false, again: false, warned: false };
  function cloudSoon() {
    if (!cloud.user) return;
    clearTimeout(cloud.timer);
    cloud.timer = setTimeout(cloudPush, 2500);
  }
  function libDirty(e) { return e.updated !== e.syncedUpdated; }
  function cloudPush() {
    if (!cloud.user) return;
    // Nothing is sent until this account's own list has been read: what is
    // in the browser may be another account's.
    if (!cloud.ok) { cloudPull(); return; }
    if (cloud.busy) { cloud.again = true; return; }
    // About 2 MB a request: the rest of a long list follows in the next.
    var put = [], size = 0;
    getLib().filter(libDirty).forEach(function (e) {
      var one = { id: e.id, chars: e.chars || [], meta: e.meta || {}, updated: e.updated || 0, base: e.saved || 0 };
      var n = JSON.stringify(one).length;
      if (put.length >= 60 || (put.length && size + n > 2e6)) { cloud.again = true; return; }
      put.push(one); size += n;
    });
    var gone = goneList();
    if (!put.length && !gone.length) return;
    cloud.busy = true;
    var body = JSON.stringify({ put: put, remove: gone });
    fetch('/api/my-scripts', {
      // keepalive lets a save finish while the page is closing, but the
      // browser refuses one over 64 KB outright.
      method: 'POST', credentials: 'same-origin', keepalive: new Blob([body]).size < 60000,
      headers: writeHeaders,
      body: body
    }).then(function (r) { return r.ok ? r.json() : null; }).then(function (j) {
      cloud.busy = false;
      if (!j) { cloudRetry(); return; }
      cloud.tries = 0;
      var sentAt = {};
      put.forEach(function (e) { sentAt[e.id] = e.updated; });
      var lib = getLib();
      lib.forEach(function (e) {
        if (j.saved && j.saved[e.id] != null) {
          e.saved = j.saved[e.id];
          // Edited again while this was in flight: still dirty.
          if (e.updated === sentAt[e.id]) e.syncedUpdated = e.updated;
        } else if (j.lost && j.lost.indexOf(e.id) !== -1 && e.updated === sentAt[e.id]) {
          // The account's copy was newer and stays (this one is kept there
          // as "(older copy)"): the list read below replaces it.
          e.saved = -1; e.syncedUpdated = e.updated;
        }
      });
      writeJSON(LIB_KEY, lib);
      writeJSON(LIB_GONE_KEY, goneList().filter(function (g) { return !gone.some(function (x) { return x.id === g.id; }); }));
      // Deleted here, but saved again somewhere else since: the account
      // keeps it, and the list read below brings it back.
      var kept = j.keptScripts || (j.kept && j.script ? [j.script] : []);
      if (kept.length) toast('"' + ((((kept[0] && kept[0].meta) || {}).name || '').trim() || 'A script') + '" was changed on another device, so it was kept.', 4500);
      if ((j.full || j.tooBig) && !cloud.warned) {
        cloud.warned = true;
        toast(j.full ? 'Your account holds ' + (j.max || LIB_MAX) + ' scripts. Delete one to save more there.'
                     : 'A script is too large to save to your account. It is still kept in this browser.', 4500);
      }
      paintLibrary();
      if (j.conflicts || kept.length) cloudPull();
      else if (cloud.again) {
        cloud.again = false;
        // Don't keep resubmitting a whole batch the account can't accept.
        if (Object.keys(j.saved || {}).length || (!j.full && !j.tooBig)) cloudPush();
      }
    }).catch(function () { cloud.busy = false; cloudRetry(); });
  }
  // [{id, base}]: base is the account's stamp when it was deleted here (an
  // older browser copy of this list holds bare ids).
  function goneList() {
    var a = readJSON(LIB_GONE_KEY, []);
    return (Array.isArray(a) ? a : []).map(function (g) { return typeof g === 'string' ? { id: g } : g; })
      .filter(function (g) { return g && g.id; });
  }
  function cloudRetry() {
    cloud.tries = (cloud.tries || 0) + 1;
    if (cloud.tries > 4) {
      if (!cloud.failed) { cloud.failed = true; toast('Could not save to your account. Your scripts are kept in this browser.', 4500); }
      return;
    }
    clearTimeout(cloud.timer);
    cloud.timer = setTimeout(cloudPush, 20000 * cloud.tries);
  }
  /* Read the account's list and fold it into this browser's. */
  function stashOf(stash, k) { return Object.prototype.hasOwnProperty.call(stash, k) && Array.isArray(stash[k]) ? stash[k] : null; }
  function cloudPull() {
    if (cloud.pulling) return cloud.pulling;
    cloud.pulling = fetch('/api/my-scripts', { credentials: 'same-origin' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) {
        cloud.pulling = null;
        if (!j || !Array.isArray(j.scripts)) return;
        if (String(j.owner) !== session.owner) { location.reload(); return; }
        var who = 'id:' + session.owner;
        syncLibrary();   // what is open, as it stands, before the two lists meet
        var local = getLib(), openId = getMeta().libId;
        var stash = readJSON(LIB_STASH_KEY, {});
        if (!stash || typeof stash !== 'object' || Array.isArray(stash)) stash = {};
        // This account's own set-aside edits come back.
        [who, cloud.user].forEach(function (k) {
          (stashOf(stash, k) || []).forEach(function (e) {
            if (e && e.id && !local.some(function (x) { return x.id === e.id; })) local.push(e);
          });
          delete stash[k];
        });
        writeJSON(LIB_STASH_KEY, stash);
        var gone = goneList().map(function (g) { return g.id; });
        var byId = Object.create(null);
        local.forEach(function (e) { byId[e.id] = e; });
        var srvIds = Object.create(null), out = [], reopen = null;
        j.scripts.forEach(function (sv) {
          srvIds[sv.id] = 1;
          if (gone.indexOf(sv.id) !== -1) return; // deleted here; the delete goes up with the next push
          var e = byId[sv.id];
          var fresh = { id: sv.id, chars: sv.chars || [], meta: sv.meta || {}, updated: sv.updated, saved: sv.saved, syncedUpdated: sv.updated };
          if (!e) { out.push(fresh); return; }
          if (e.saved === sv.saved || libDirty(e)) { out.push(e); return; }
          out.push(fresh);
          if (sv.id === openId) reopen = fresh;
        });
        local.forEach(function (e) {
          if (srvIds[e.id]) return;
          // Agreed with the account once and unchanged since: deleted there.
          if (e.saved != null && !libDirty(e)) return;
          out.push(e);
        });
        out.sort(function (a, b) { return (b.updated || 0) - (a.updated || 0); });
        writeJSON(LIB_KEY, out);
        cloud.ok = true;
        // The open script changed on another device and not here: show it. One
        // deleted there is not written back (syncLibrary says so).
        if (reopen) takeNewer(reopen); else syncLibrary();
        paintLibrary();
        cloudPush();
      }).catch(function () { cloud.pulling = null; /* the browser's copy carries on */ });
    return cloud.pulling;
  }
  function cloudStart() {
    cloud.user = String(session.username || '').toLowerCase();
    paintLibrary();
    if (!cloud.user) return;
    cloudPull();
    // Leaving with a change not sent yet: send it now.
    window.addEventListener('pagehide', function () { if (cloud.user) { syncLibrary(); clearTimeout(cloud.timer); cloudPush(); } });
  }
  function libEntry(id) {
    var lib = getLib();
    for (var i = 0; i < lib.length; i++) if (lib[i].id === id) return lib[i];
    return null;
  }
  function snapshot(id) {
    return { id: id, chars: order.slice(), meta: getMeta(), updated: Date.now() };
  }

  /* Whatever is open is written back to its saved copy as it changes, so
     switching scripts never loses anything. A script with no characters and
     no name has nothing worth a slot, so it does not take one until it does. */
  var savedTimer = null;
  function flashSaved() {
    var el = $('sbx-saved');
    if (!el) return;
    el.textContent = 'Saved';
    el.classList.add('on');
    if (savedTimer) clearTimeout(savedTimer);
    savedTimer = setTimeout(function () { el.classList.remove('on'); }, 1600);
  }
  /* What a confirm says happens to the open script: with My Scripts full
     and this one not in it yet, or when it was deleted there, it is NOT
     kept, and saying it was loses it. */
  function keptNote() {
    var id = getMeta().libId, lib = getLib();
    if (lib.some(function (e) { return e.id === id; })) return 'What you have open is kept in My Scripts.';
    if (id && seenVer[id] && seenVer[id].keys[contentKey(order, getMeta())]) return 'What you have open was deleted from My Scripts. Undo brings it back.';
    return lib.length < LIB_MAX ? 'What you have open is kept in My Scripts.'
      : 'My Scripts is full (' + LIB_MAX + '), so what you have open will not be kept. Undo brings it back.';
  }
  /* The saved copy moved on without this tab, and this tab has nothing of
     its own on top: show the newer one. */
  function takeNewer(e) {
    var m = JSON.parse(JSON.stringify(e.meta || {}));
    m.libId = e.id;
    mark('the newer copy');
    setMeta(m);
    primeForm();
    replaceOrder((e.chars || []).slice(), true);
    noteSeen(e.id, contentKey(order, m));
    toast('Updated to the newer copy of this script.');
  }
  var goneSaid = Object.create(null);
  /* The open script into its saved copy. `force` is Save itself: a script
     deleted from My Scripts is put back by that and by a change to it,
     never by just being open. */
  function syncLibrary(force) {
    var m = getMeta(), lib = getLib(), id = m.libId || '';
    var ver = id && seenVer[id], mine = contentKey(order, m), said = '';
    if (id) {
      var at = -1;
      for (var i = 0; i < lib.length; i++) if (lib[i].id === id) { at = i; break; }
      if (at === -1) {
        if (ver && ver.keys[mine] && !force) {
          if (!goneSaid[id]) toast('This script was deleted from My Scripts. It is saved again if you change it.', 4500);
          goneSaid[id] = 1;
          return;
        }
        if (ver && !force) said = 'This script was deleted from My Scripts. Yours is kept as a new one.';
      } else {
        var theirs = contentKey(lib[at].chars, lib[at].meta);
        // Nothing changed: no new edit time, so opening a script is never
        // an edit that could outrank one made on another device.
        if (mine === theirs) { noteSeen(id, mine); return; }
        if (!ver || ver.keys[theirs]) {
          lib[at] = snapshot(id);
          setLib(lib);
          noteSeen(id, mine);
          paintLibrary();
          flashSaved();
          return;
        }
        // Saved by somebody else since this tab last looked.
        if (ver.clean === mine) {
          var own = shareOwner();
          // Another tab is writing this same script: its changes come
          // through the shared copy (shareChanged).
          if (own.tab && own.tab !== TAB_ID && own.lib === id) return;
          takeNewer(lib[at]);
          return;
        }
        // Changed in both places: theirs stays, this one becomes its own
        // entry. Like any copy it is not an edit of the published page.
        if (lib.length >= LIB_MAX) {
          if (!goneSaid[id]) toast('This script was changed elsewhere, and My Scripts is full. Yours is not saved.', 4500);
          goneSaid[id] = 1;
          return;
        }
        m.name = ((m.name || 'Untitled Script') + ' (copy)').slice(0, 90);
        delete m.editSlug;
        delete m.handoffId;
        said = 'This script was changed elsewhere. Yours is kept as "' + m.name + '".';
      }
    }
    if (!order.length && !(m.name || '').trim()) return;
    if (lib.length >= LIB_MAX) { paintLibrary(); return; }
    var nid = uid();
    retag(id, nid);
    m.libId = nid;
    setMeta(m);
    lib.unshift(snapshot(nid));
    setLib(lib);
    noteSeen(nid, contentKey(order, m));
    if (said) { paintBarName(); paintEditNote(); toast(said, 4500); }
    paintLibrary();
    flashSaved();
  }

  function saveCurrentToLibrary() {
    var m = getMeta();
    if (!order.length && !(m.name || '').trim()) {
      alert('Nothing to save yet. Add a character or name the script.');
      return;
    }
    if (!libEntry(m.libId) && getLib().length >= LIB_MAX) {
      alert('My Scripts holds ' + LIB_MAX + '. Delete one to save another.');
      return;
    }
    syncLibrary(true);
    showSide('lib');
  }

  function loadEntry(id) {
    var e = libEntry(id);
    if (!e) return;
    if (e.id === getMeta().libId) {
      if (window.innerWidth <= 900) closeSide();
      return;
    }
    syncLibrary();                       // keep whatever is open
    mark('open ' + ((e.meta && e.meta.name) || 'a saved script'));
    anotherScript();
    var m = e.meta && typeof e.meta === 'object' ? e.meta : {};
    m.libId = e.id;
    setMeta(m);
    primeForm();
    replaceOrder(Array.isArray(e.chars) ? e.chars : [], true);
    noteSeen(e.id, contentKey(e.chars, e.meta));
    paintLibrary();
    if (window.innerWidth <= 900) closeSide();
  }

  function newScript() {
    if (order.length || (getMeta().name || '').trim()) {
      if (!confirm('Start a new, empty script?\n\n' + keptNote())) return;
      syncLibrary();
    }
    mark('new script');
    anotherScript();
    setMeta({});
    primeForm();
    replaceOrder([], true);
    paintLibrary();
    showTab('meta');
    if (window.innerWidth > 900) $('sb-name2').focus();
  }

  function deleteEntry(id) {
    var e = libEntry(id);
    if (!e) return;
    var name = (e.meta && e.meta.name) || 'this script';
    if (!confirm('Delete "' + name + '" from My Scripts?\n\nThis cannot be undone.')) return;
    if (e.saved != null) {
      var gone = goneList();
      if (!gone.some(function (g) { return g.id === id; })) { gone.push({ id: id, base: e.saved }); writeJSON(LIB_GONE_KEY, gone); }
    }
    setLib(getLib().filter(function (x) { return x.id !== id; }));
    // The open script: close it too, or the next autosave puts it straight
    // back. Undo still reopens it.
    delete seenVer[id];
    if (getMeta().libId === id) {
      mark('delete script');
      anotherScript();
      setMeta({});
      primeForm();
      replaceOrder([], true);
    }
    paintLibrary();
  }
  function renameEntry(id) {
    var e = libEntry(id);
    if (!e) return;
    var name = window.prompt('Name for this script:', (e.meta && e.meta.name) || '');
    if (name == null) return;
    var open = getMeta().libId === id;
    if (open) syncLibrary();   // the last keystrokes first
    var lib = getLib();
    lib.forEach(function (x) {
      if (x.id !== id) return;
      x.meta = x.meta || {};
      x.meta.name = name.slice(0, 90);
      x.updated = Date.now();
    });
    setLib(lib);
    if (open && getMeta().libId === id) {
      noteSeen(id, contentKey(libEntry(id).chars, libEntry(id).meta));
      patchMeta(function (m) { m.name = name.slice(0, 90); });
      primeForm();
    }
    paintLibrary();
  }
  function duplicateEntry(id) {
    var e = libEntry(id);
    if (!e) return;
    var lib = getLib();
    if (lib.length >= LIB_MAX) {
      alert('My Scripts holds ' + LIB_MAX + '. Delete one to make room for a copy.');
      return;
    }
    var copy = {
      id: uid(),
      chars: (e.chars || []).slice(),
      meta: JSON.parse(JSON.stringify(e.meta || {})),
      updated: Date.now()
    };
    copy.meta.name = ((copy.meta.name || 'Untitled Script') + ' (copy)').slice(0, 90);
    // A copy is a new script, never a second editor for the same published
    // page: keep editSlug and the library id off it.
    delete copy.meta.editSlug;
    delete copy.meta.libId;
    delete copy.meta.handoffId;
    lib.unshift(copy);
    setLib(lib);
    paintLibrary();
  }

  /* Every saved script as one file, and the way back. A restore MERGES:
     entries already here (by id) are left alone, new ones are added until
     My Scripts is full, and it says what it did. */
  function backupLibrary() {
    syncLibrary();
    var lib = getLib();
    if (!lib.length) { toast('Nothing saved yet.'); return; }
    download('botc-scripts-backup.json', JSON.stringify({
      app: 'botc-script-library', v: 1, exported: new Date().toISOString(), scripts: lib
    }, null, 2));
  }
  function restoreLibrary(text) {
    var data;
    try { data = JSON.parse(text); } catch (e) { alert('That is not a My Scripts backup file.'); return; }
    var list = Array.isArray(data) ? data : (data && Array.isArray(data.scripts) ? data.scripts : null);
    if (!list) { alert('That is not a My Scripts backup file.'); return; }
    var lib = getLib(), have = Object.create(null);
    lib.forEach(function (e) { have[e.id] = 1; });
    var added = 0, skipped = 0, full = 0;
    list.forEach(function (e) {
      if (!e || !Array.isArray(e.chars)) return;
      if (e.id && have[e.id]) { skipped++; return; }
      if (lib.length >= LIB_MAX) { full++; return; }
      var id = e.id || uid();
      lib.push({
        id: id,
        chars: e.chars.filter(function (x) { return typeof x === 'string'; }).slice(0, 200),
        meta: (e.meta && typeof e.meta === 'object') ? e.meta : {},
        updated: Number(e.updated) || Date.now()
      });
      have[id] = 1;
      added++;
    });
    setLib(lib);
    paintLibrary();
    toast('Restored ' + added + ' script' + (added === 1 ? '' : 's') +
      (skipped ? ', ' + skipped + ' already here' : '') +
      (full ? ', ' + full + ' left out (My Scripts holds ' + LIB_MAX + ')' : '') + '.', 3600);
  }

  function paintLibrary() {
    var lib = getLib();
    var q = ($('sbx-lib-q').value || '').trim().toLowerCase();
    var cur = getMeta().libId;
    /* Three kinds of entry, counted apart: ordinary scripts, the "(older
       copy)" the account keeps when two devices disagreed (its id is minted
       by the Worker, 'c…'; the builder's own start with 's'), and, logged
       in, scripts this browser has not got onto the account yet. Copies
       count towards the limit on the account, so "full" says so. */
    var copies = 0, localOnly = 0;
    lib.forEach(function (e) {
      if (/^c/.test(String(e.id)) && / \(older copy\)$/.test(String((e.meta && e.meta.name) || ''))) copies++;
      if (cloud.user && e.saved == null) localOnly++;
    });
    var plain = lib.length - copies;
    $('sbx-lib-n').textContent = lib.length ? '(' + plain + ')' : '';
    var synced = cloud.ok && !lib.some(libDirty) && !goneList().length;
    var bits = [plain + ' of ' + LIB_MAX + ' scripts'];
    if (copies) bits.push(copies + ' older ' + (copies === 1 ? 'copy' : 'copies'));
    if (localOnly) bits.push(localOnly + ' only in this browser');
    $('sbx-lib-count').textContent = bits.join(', ') + (localOnly || !cloud.user ? '' : (synced ? ', saved to your account' : ''));
    var login = $('sbx-lib-login');
    if (login) {
      login.hidden = !!cloud.user;
      login.href = 'login?next=' + encodeURIComponent(location.pathname + location.search);
    }
    var full = $('sbx-lib-full');
    full.hidden = lib.length < LIB_MAX;
    full.textContent = copies ? 'Full: new scripts are not saved. Older copies count. Delete one to save another.'
                              : 'Full: new scripts are not saved. Delete one to save another.';

    var shown = lib.filter(function (e) {
      if (!q) return true;
      var m = e.meta || {};
      return ((m.name || '') + ' ' + (m.author || '')).toLowerCase().indexOf(q) !== -1;
    });
    shown.sort(function (a, b) { return (b.updated || 0) - (a.updated || 0); });
    if (!shown.length) {
      $('sbx-lib-list').innerHTML = '<p class="sbx-note">' +
        (lib.length ? 'No saved script matches that.'
                    : 'Nothing saved yet. Build a script and it is kept here automatically.') +
        '</p>';
      return;
    }
    $('sbx-lib-list').innerHTML = shown.map(function (e) {
      var m = e.meta || {};
      var n = (e.chars || []).length;
      var bits = [n + ' character' + (n === 1 ? '' : 's')];
      if (m.author) bits.push('by ' + m.author);
      bits.push(ago(e.updated));
      if (m.editSlug) bits.push('published');
      return '<div class="sbx-lib-item' + (e.id === cur ? ' on' : '') + '" data-id="' + esc(e.id) + '">' +
        '<button type="button" class="sbx-lib-open" data-act="open">' +
          '<span class="sbx-lib-name">' + esc((m.name || '').trim() || 'Untitled Script') + '</span>' +
          '<span class="sbx-lib-meta">' + esc(bits.join(' · ')) + '</span>' +
        '</button>' +
        '<span class="sbx-lib-acts">' +
          '<button type="button" data-act="rename" title="Rename" aria-label="Rename">' + ico('pencil') + '</button>' +
          '<button type="button" data-act="dup" title="Duplicate" aria-label="Duplicate">' + ico('copy') + '</button>' +
          '<button type="button" data-act="del" title="Delete" aria-label="Delete">' + ico('trash') + '</button>' +
        '</span></div>';
    }).join('');
  }

  // ══════════════════════════════════════════════════════════════════════
  //  The details form
  // ══════════════════════════════════════════════════════════════════════
  /* The name and author are typed in the bar or in Details; each box
     follows the other, and the bar's boxes are as wide as their text. */
  function paintBarName() {
    var m = getMeta();
    [['sb-name', 'name'], ['sb-author', 'author'], ['sb-name2', 'name'], ['sb-author2', 'author']].forEach(function (p) {
      var el = $(p[0]);
      if (el && el !== document.activeElement) el.value = m[p[1]] || '';
    });
    ['sb-name', 'sb-author'].forEach(fitBarBox);
  }
  var fitCtx = null;
  function fitBarBox(id) {
    var el = $(id);
    if (!el) return;
    fitCtx = fitCtx || document.createElement('canvas').getContext('2d');
    var cs = getComputedStyle(el);
    fitCtx.font = cs.fontStyle + ' ' + cs.fontWeight + ' ' + cs.fontSize + ' ' + cs.fontFamily;
    el.style.width = Math.ceil(fitCtx.measureText(el.value || el.placeholder).width + 14) + 'px';
  }
  /* Export's logo and background: an uploaded image or an image link, shown
     under its box. An upload is stored as its address on the live site,
     which is what the exported file needs; the preview reads it from
     whichever copy of the site this page is on. */
  var SITE_ASSETS = 'https://botchomebrew.wiki/assets/';
  function localImg(v) { return v.indexOf(SITE_ASSETS) === 0 ? SITE_ROOT + 'assets/' + v.slice(SITE_ASSETS.length) : v; }
  /* A typed link that is not https:// is never exported: the stored image
     is cleared, the box is marked, and it keeps the text so it can be
     fixed. `force` (another script opened, an upload) drops the mark. */
  var IMG_FIELDS = [['sb-logo', 'sb-logo-prev', 'exportLogo', 'sb-logo-err'], ['sb-bg', 'sb-bg-prev', 'exportBg', 'sb-bg-err']];
  function setImgErr(p, bad) {
    var box = $(p[0]), err = $(p[3]);
    box.classList.toggle('sbx-bad', !!bad);
    if (bad) box.setAttribute('aria-invalid', 'true'); else box.removeAttribute('aria-invalid');
    if (err) {
      err.hidden = !bad;
      err.textContent = bad ? 'Only https:// links work. Nothing is exported for the ' + (p[2] === 'exportLogo' ? 'logo' : 'background') + '.' : '';
    }
  }
  function paintExportImages(force) {
    var m = getMeta();
    IMG_FIELDS.forEach(function (p) {
      var v = m[p[2]] || '';
      if (force) setImgErr(p, false);
      var box = $(p[0]);
      if (box !== document.activeElement && !box.classList.contains('sbx-bad')) box.value = v;
      var img = $(p[1]);
      img.hidden = !v;
      if (v && img.getAttribute('src') !== localImg(v)) img.src = localImg(v);
    });
  }
  /* An image picked for the logo or background: made no larger than 1600px
     (a GIF is sent as it is), uploaded to the account, and its address put
     in the box. */
  function uploadExportImage(file, key, btn) {
    if (!cloud.user) { toast('Log in to upload an image, or paste an image link.'); return; }
    if (!file || !/^image\/(png|jpeg|webp|gif)$/.test(file.type)) { toast('Pick a PNG, JPEG, WebP or GIF.'); return; }
    uploadExportData(shrinkImage(file, 1600), key, btn);
  }
  /* A picture (a promise of its data URL) to the account, and its address
     into the box: Upload's file, or the background maker's picture. */
  // `made` marks a logo from the maker: it carries the script's name, so
  // the app's own title is switched off in the same step.
  function uploadExportData(dataP, key, btn, made) {
    var label = btn.innerHTML;
    // Another script may be open by the time it arrives: it belongs to this one.
    syncLibrary();
    var forKey = openKey, forId = getMeta().libId;
    btn.disabled = true;
    btn.textContent = 'Uploading…';
    function done() { btn.disabled = false; btn.innerHTML = label; }
    Promise.resolve(dataP).then(function (data) {
      return fetch('/api/my-scripts/image', {
        method: 'POST', credentials: 'same-origin',
        headers: writeHeaders,
        body: JSON.stringify({ data: data })
      });
    }).then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
      .then(function (res) {
        done();
        if (!res.ok || !res.j.path) { toast((res.j && res.j.error) || 'The upload failed.', 4000); return; }
        var url = SITE_ASSETS + res.j.path;
        if (openKey !== forKey && (!forId || getMeta().libId !== forId)) {
          var lib = getLib(), e = lib.filter(function (x) { return x.id === forId; })[0];
          if (!e) { toast('Uploaded, but the script it was for is gone.', 4000); return; }
          e.meta = e.meta || {};
          e.meta[key] = url;
          if (made) e.meta.hideTitle = true;
          e.updated = Date.now();
          setLib(lib);
          noteSeen(forId, contentKey(e.chars, e.meta));
          paintLibrary();
          toast('Uploaded to "' + ((e.meta.name || '').trim() || 'Untitled Script') + '".', 4000);
          return;
        }
        patchMeta(function (m) { m[key] = url; if (made) m.hideTitle = true; }, null, key === 'exportLogo' ? 'set the logo' : 'set the background');
        if (made) $('sb-hidetitle').checked = true;
        paintExportImages(true);
        paintJsonPreview();
      })
      .catch(function () { done(); toast('The upload failed. Check your connection and try again.', 4000); });
  }
  function shrinkImage(file, max) {
    return new Promise(function (resolve, reject) {
      var fr = new FileReader();
      fr.onerror = reject;
      fr.onload = function () {
        var src = fr.result;
        if (file.type === 'image/gif') { resolve(src); return; }
        var img = new Image();
        img.onerror = reject;
        img.onload = function () {
          var k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
          if (k === 1 && file.size < 1.5 * 1024 * 1024) { resolve(src); return; }
          var c = document.createElement('canvas');
          c.width = Math.round(img.naturalWidth * k);
          c.height = Math.round(img.naturalHeight * k);
          c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
          var out = c.toDataURL('image/webp', 0.9);
          resolve(out.indexOf('data:image/webp') === 0 ? out : c.toDataURL('image/png'));
        };
        img.src = src;
      };
      fr.readAsDataURL(file);
    });
  }
  // ── a character for this script only ────────────────────────────────
  /* Name, team, ability and an icon: uploaded, or picked from the Starlit
     Gallery through the same picker the character editors use
     (starlit-picker.js puts the PNG into the file box with a change event).
     The icon goes to the account like the logo (/api/my-scripts/image), so
     it needs a login; the rest does not. */
  function openOwnChar(slug) {
    var cur = slug ? ownOf(ownChars(), slug) : null;
    if (slug && !cur) return;
    var d = ownEntry(cur || { name: '', team: 'townsfolk' });
    var img = d.image || '', busy = false;
    var dlg = document.createElement('dialog');
    dlg.className = 'sbx-dlg sbx-own';
    dlg.innerHTML = '<h3 class="sbx-pop-title">' + (cur ? 'Edit character' : 'New character') + '</h3>' +
      '<p class="sbx-own-hint">Only on this script. It is not added to the wiki.</p>' +
      '<div class="sbx-own-top">' +
        '<img class="sbx-own-img" alt="">' +
        '<div class="sbx-own-pick">' +
          '<button type="button" class="sbx-b-sm" data-v="up">' + ico('upload') + ' Upload icon</button>' +
          '<button type="button" class="sbx-b-sm" data-v="starlit" data-starlit-into="sbx-own-file" disabled>Starlit Gallery</button>' +
          '<button type="button" class="sbx-b-sm" data-v="noimg"' + (img ? '' : ' hidden') + '>Remove icon</button>' +
          '<input type="file" id="sbx-own-file" accept="image/png,image/jpeg,image/webp" hidden>' +
        '</div>' +
      '</div>' +
      '<label class="bgm-row">Name <input type="text" data-f="name" maxlength="60" autocomplete="off"></label>' +
      '<label class="bgm-row">Team <select data-f="team">' + OWN_TEAMS.map(function (t) {
        return '<option value="' + t + '">' + TEAMS[TEAM_INDEX[t]][1] + '</option>';
      }).join('') + '</select></label>' +
      '<label class="sbx-own-ab">Ability<textarea data-f="ability" rows="3" maxlength="500"></textarea></label>' +
      '<p class="bgm-note" hidden></p>' +
      '<div class="sbx-dlg-btns">' +
        (cur ? '<button type="button" class="sbx-b-sm" data-v="remove">Remove from script</button>' : '') +
        '<button type="button" class="sbx-b-sm" data-v="close">Cancel</button>' +
        '<button type="button" class="sbx-b-sm sbx-dlg-go" data-v="save">' + (cur ? 'Save' : 'Add to script') + '</button>' +
      '</div>';
    document.body.appendChild(dlg);
    var q = function (sel) { return dlg.querySelector(sel); };
    var pic = q('.sbx-own-img'), file = q('#sbx-own-file');
    pic.onerror = function () { if (pic.src.indexOf('favicon') === -1) pic.src = 'assets/logo/favicon.png'; };
    q('[data-f=name]').value = cur ? d.name : '';
    q('[data-f=team]').value = d.team;
    q('[data-f=ability]').value = d.ability;
    function note(t) { var n = q('.bgm-note'); n.textContent = t || ''; n.hidden = !t; }
    function paintPic() {
      pic.src = img ? localImg(img) : 'assets/logo/favicon.png';
      q('[data-v=noimg]').hidden = !img;
    }
    paintPic();
    if (!cloud.user) note('Log in to add an icon.');
    if (window.BotcData) {
      window.BotcData.script('starlit-picker.js').then(function () { q('[data-v=starlit]').disabled = false; }, function () {});
    }

    // The gallery opens over the page, and a modal dialog is drawn above
    // everything, so it steps aside until the gallery closes.
    var watch = null;
    function stepAside() {
      dlg.close();
      watch = new MutationObserver(function () {
        if (document.querySelector('.starlit-picker')) return;
        watch.disconnect(); watch = null;
        if (dlg.isConnected && !dlg.open) dlg.showModal();
      });
      watch.observe(document.body, { childList: true });
    }
    function setBusy(on, label) {
      busy = on;
      ['up', 'starlit', 'save'].forEach(function (v) { var b = q('[data-v=' + v + ']'); if (b) b.disabled = on; });
      note(on ? label : '');
    }
    file.addEventListener('change', function () {
      var f = file.files && file.files[0];
      file.value = '';
      if (!f) return;
      if (!cloud.user) { note('Log in to add an icon.'); return; }
      if (!/^image\/(png|jpeg|webp)$/.test(f.type)) { note('Pick a PNG, JPEG or WebP.'); return; }
      setBusy(true, 'Uploading…');
      var fit = window.BotcData ? window.BotcData.script('art-normalize.js').catch(function () {}) : Promise.resolve();
      Promise.all([shrinkImage(f, 1200), fit]).then(function (r) {
        var src = r[0];
        return typeof window.normalizeArtDataURL === 'function'
          ? window.normalizeArtDataURL(src).catch(function () { return src; }) : src;
      }).then(function (data) {
        return fetch('/api/my-scripts/image', {
          method: 'POST', credentials: 'same-origin',
          headers: writeHeaders,
          body: JSON.stringify({ data: data })
        });
      }).then(function (res) { return res.json().then(function (j) { return { ok: res.ok, j: j }; }); })
        .then(function (res) {
          setBusy(false);
          if (!res.ok || !res.j.path) { note((res.j && res.j.error) || 'The upload failed.'); return; }
          img = SITE_ASSETS + res.j.path;
          paintPic();
        })
        .catch(function () { setBusy(false); note('The upload failed. Check your connection and try again.'); });
    });
    function close() { if (watch) watch.disconnect(); dlg.close(); dlg.remove(); }
    function save() {
      var name = q('[data-f=name]').value.trim();
      if (!name) { note('Give it a name.'); q('[data-f=name]').focus(); return; }
      // on top of what it already carries (an imported one's night order and reminders)
      var next = ownEntry(Object.assign({}, cur, { name: name, team: q('[data-f=team]').value, ability: q('[data-f=ability]').value, image: img }));
      var s = slug || (OWN_PREFIX + uid());
      mark((cur ? 'edit ' : 'add ') + name);
      var m = getMeta();
      var own = Object.assign({}, ownChars(m));
      own[s] = next;
      m.ownChars = own;
      setMeta(m);
      if (!sel[s] && order.length < SCRIPT_MAX) { sel[s] = 1; order.push(s); }
      commitOrder();
      afterChange();
      close();
      toast((cur ? 'Saved ' : 'Added ') + name);
    }
    dlg.addEventListener('click', function (e) {
      var b = e.target.closest('button[data-v]');
      if (!b || b.disabled) return;
      var v = b.getAttribute('data-v');
      if (v === 'close') close();
      else if (v === 'save') { if (!busy) save(); }
      else if (v === 'up') { if (cloud.user) file.click(); else note('Log in to add an icon.'); }
      else if (v === 'starlit') {
        if (!cloud.user) { e.stopPropagation(); note('Log in to add an icon.'); return; }
        stepAside();   // the picker's own listener on the document opens it
      }
      else if (v === 'noimg') { img = ''; paintPic(); }
      else if (v === 'remove') { close(); removeSlug(slug); }
    });
    dlg.addEventListener('cancel', function (e) { e.preventDefault(); close(); });
    dlg.showModal();
    if (!cur) q('[data-f=name]').focus();
  }

  /* Publishing a script with characters that only exist on it: the wiki
     has no page for them, so the published page cannot show them. Say so
     before leaving, and let the reader go on anyway. */
  function goPublish(href) {
    var own = rosterChars().filter(function (c) { return c.own; });
    if (!own.length) { location.href = href; return; }
    var d = document.createElement('dialog');
    d.className = 'sbx-dlg';
    d.innerHTML = '<h3 class="sbx-pop-title">Characters not on the wiki</h3>' +
      '<p class="sbx-own-warn">' + (own.length === 1 ? 'This character was' : 'These characters were') +
        ' made for this script only, so the published page will not show ' + (own.length === 1 ? 'it' : 'them') + ':</p>' +
      '<p class="sbx-own-list">' + own.map(function (c) { return esc(c.name); }).join(', ') + '</p>' +
      '<p class="sbx-own-warn">To include ' + (own.length === 1 ? 'it' : 'them') + ', make ' + (own.length === 1 ? 'a page' : 'pages') +
        ' with <a href="create" target="_blank" rel="noopener">Create a Character</a> first.</p>' +
      '<div class="sbx-dlg-btns"><button type="button" class="sbx-b-sm" data-v="cancel">Cancel</button>' +
      '<button type="button" class="sbx-b-sm sbx-dlg-go" data-v="go">Publish anyway</button></div>';
    document.body.appendChild(d);
    function done(go) { d.close(); d.remove(); if (go) location.href = href; }
    d.addEventListener('click', function (e) {
      var b = e.target.closest('button[data-v]');
      if (b) done(b.getAttribute('data-v') === 'go');
    });
    d.addEventListener('cancel', function (e) { e.preventDefault(); done(false); });
    d.showModal();
  }

  function primeForm() {
    var m = getMeta();
    paintBarName();
    paintExportImages(true);
    $('sb-hidetitle').checked = !!m.hideTitle;
    $('sb-marks').checked = !!m.creatorMarks;
    $('sb-almanac').value = m.almanac || '';
    $('sb-notes').value = m.notes || '';
    if (idsUI) idsUI.set(m.exportIds || null);
    $('sb-boot-list').innerHTML = '';
    (Array.isArray(m.bootlegger) ? m.bootlegger : []).forEach(addBootRow);
    document.title = ((m.name || '').trim() || 'Script Builder') + ' — BOTC HomeBrew Wiki';
    paintEditNote();
  }

  /* The one that was actually biting: a script edited from its published page
     leaves editSlug, name and author behind in the shared meta, so the next
     script built here exported under the previous one's name. The name is on
     screen now, and when the meta is still tied to a published page it says
     so and offers a way out. */
  function paintEditNote() {
    var m = getMeta();
    var note = $('sbx-edit-note');
    if (!m.editSlug) { note.hidden = true; return; }
    note.hidden = false;
    note.innerHTML = 'This script is linked to the published page <a href="s/' +
      esc(m.editSlug) + '" target="_blank" rel="noopener">/s/' + esc(m.editSlug) +
      '</a>. Publishing updates that page. ' +
      '<button type="button" class="sbx-b-sm" id="sbx-detach">Unlink</button>';
    $('sbx-detach').addEventListener('click', function () {
      patchMeta(function (mm) { delete mm.editSlug; });
      paintEditNote();
      paintLibrary();
    });
  }

  function addBootRow(text) {
    var row = document.createElement('div');
    row.className = 'sbx-boot-row';
    var input = document.createElement('input');
    input.type = 'text';
    input.maxLength = 300;
    input.value = text || '';
    input.placeholder = 'e.g. The Storyteller may not use the Fortune Teller red herring.';
    var del = document.createElement('button');
    del.type = 'button';
    del.className = 'sbx-b-sm';
    del.innerHTML = ico('close');
    del.setAttribute('aria-label', 'Remove this rule');
    del.addEventListener('click', function () { row.parentNode.removeChild(row); saveBoot(); });
    input.addEventListener('input', saveBootSoon);
    row.appendChild(input);
    row.appendChild(del);
    $('sb-boot-list').appendChild(row);
  }
  function saveBoot() {
    var vals = [].slice.call($('sb-boot-list').querySelectorAll('input'))
      .map(function (i) { return i.value.trim(); }).filter(Boolean);
    patchMeta(function (m) {
      if (vals.length) m.bootlegger = vals; else delete m.bootlegger;
    }, 'typed');
  }
  var saveBootSoon = debounce(saveBoot, 350);

  // ══════════════════════════════════════════════════════════════════════
  //  The panel: which side, how wide, drawer on a phone
  // ══════════════════════════════════════════════════════════════════════
  var segs = window.ToolShell.tabs($('sbx-segs'), {
    attr: 'data-side', panels: document.querySelectorAll('.sbx-side-pane'), select: showSide
  });
  // `still`: put it back as it was on load, without opening a phone's drawer.
  function showSide(which, still) {
    segs.show(which);
    prefs.side = which;
    savePrefs();
    if (which === 'lib') paintLibrary();
    if (side.narrow() && still !== true) side.open();
  }
  // On a narrow screen the panel is a drawer (ToolShell.drawer).
  var side = window.ToolShell.drawer({
    side: $('sbx-side'), scrim: $('sbx-scrim'), opener: $('sbx-open'), closer: $('sbx-close'), lock: 'sbx-locked'
  });
  function closeSide() { side.close(); }

  var SIDE_MIN = 240;
  function sideMax() { return Math.max(SIDE_MIN + 60, Math.min(window.innerWidth - 300, 1100)); }
  function setSideWidth(px, save) {
    px = Math.round(Math.max(SIDE_MIN, Math.min(sideMax(), px)));
    $('sbx').style.setProperty('--sbx-side', px + 'px');
    if (save) { prefs.side_w = px; savePrefs(); }
    return px;
  }
  function wideWidth() { return Math.min(sideMax(), Math.round(window.innerWidth * 0.62)); }
  function applyWide(on) {
    prefs.wide = !!on;
    savePrefs();
    $('sbx-wide').classList.toggle('on', !!on);
    $('sbx-wide').setAttribute('aria-pressed', on ? 'true' : 'false');
    setSideWidth(on ? wideWidth() : (prefs.side_w || 330), false);
  }

  function wireResize() {
    var grip = $('sbx-grip'), dragging = false;
    grip.addEventListener('pointerdown', function (e) {
      dragging = true;
      document.documentElement.classList.add('sbx-resizing');
      try { grip.setPointerCapture(e.pointerId); } catch (err) { /* fine */ }
      e.preventDefault();
    });
    grip.addEventListener('pointermove', function (e) {
      if (!dragging) return;
      var box = $('sbx').getBoundingClientRect();
      setSideWidth(e.clientX - box.left, false);
      e.preventDefault();
    });
    function stop() {
      if (!dragging) return;
      dragging = false;
      document.documentElement.classList.remove('sbx-resizing');
      var w = parseInt(getComputedStyle($('sbx')).getPropertyValue('--sbx-side'), 10);
      if (w) { prefs.side_w = w; prefs.wide = w > wideWidth() - 60; savePrefs(); }
      $('sbx-wide').classList.toggle('on', !!prefs.wide);
    }
    grip.addEventListener('pointerup', stop);
    grip.addEventListener('pointercancel', stop);
  }

  // ══════════════════════════════════════════════════════════════════════
  //  Wiring
  // ══════════════════════════════════════════════════════════════════════
  function wire() {
    // ── the add list: one delegated listener for every row ──
    $('sb-add-list').addEventListener('click', function (e) {
      if (Date.now() < suppressClickUntil) { e.preventDefault(); return; }
      var die = e.target.closest('[data-group-random]');
      if (die) {
        var grpEl = die.closest('.sbx-add-group');
        var cands = groupMatches(grpEl.getAttribute('data-group')).filter(function (c) { return !sel[c.slug]; });
        if (!cands.length) { toast('Nothing left to draw from in that group.'); return; }
        var ps = cands[Math.floor(Math.random() * cands.length)].slug;
        if (ps && bySlug[ps] && !toggle(ps)) toast('Added ' + bySlug[ps].name + '.');
        return;
      }
      var more = e.target.closest('[data-more]');
      if (more) {
        var mk = more.getAttribute('data-more');
        panelLimit[mk] = (panelLimit[mk] || PANEL_STEP) + PANEL_MORE;
        renderPanel();
        return;
      }
      var head = e.target.closest('.sbx-add-grouphead');
      if (head) {
        var grp = head.parentNode;
        var gk = grp.getAttribute('data-group') || grp.getAttribute('data-team');
        var folded = grp.classList.toggle('collapsed');
        prefs.collapsed = prefs.collapsed || {};
        if (folded) prefs.collapsed[gk] = true; else delete prefs.collapsed[gk];
        savePrefs();
        // A folded group draws no rows, so opening one draws them.
        if (!folded) renderPanel();
        return;
      }
      var chev = e.target.closest('.sbx-add-chev');
      if (chev) {
        var row = chev.closest('.sbx-add-row');
        if (row) row.classList.toggle('open');
        return;
      }
      var item = e.target.closest('.sbx-add-item');
      if (!item) return;
      toggle(item.getAttribute('data-slug'));
    });
    // Enter in the search box adds the marked row (enterPick), so a script
    // can be typed in: name, Enter, name, Enter. ↑↓ walk the list first when
    // that is not the one wanted.
    $('sb-filter').addEventListener('keydown', function (e) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); moveHighlight(e.key === 'ArrowDown' ? 1 : -1); return; }
      if (e.key !== 'Enter') return;
      e.preventDefault();
      if (searchTimer) filterPanel(true);
      var pick = hiRow && hiRow.isConnected ? bySlug[hiRow.getAttribute('data-slug')] : enterPick();
      if (!pick) { toast('Nothing matches that.'); return; }
      var slug = pick.slug;
      if (!toggle(slug)) toast((sel[slug] ? 'Added ' : 'Removed ') + bySlug[slug].name);
    });
    $('sb-filter').addEventListener('input', searchSoon);
    $('sb-filter').addEventListener('blur', function () { highlight(null); });
    $('sbx-picks').addEventListener('click', function (e) {
      if (Date.now() < suppressClickUntil) { e.preventDefault(); return; }
      var b = e.target.closest('.sbx-pick');
      if (!b) return;
      var slug = b.getAttribute('data-slug');
      if (!bySlug[slug]) return;
      if (!toggle(slug)) toast((sel[slug] ? 'Added ' : 'Removed ') + bySlug[slug].name);
    });
    wirePeek($('sbx-picks'));
    // Add or remove everything the panel is showing — a creator's whole set
    // in one click after filtering to them.
    $('sb-new-char').addEventListener('click', function () { openOwnChar(''); });
    // Every way to the publish page goes past the script-only check.
    document.addEventListener('click', function (e) {
      var a = e.target.closest && e.target.closest('a[href^="publish-script"]');
      if (!a || e.defaultPrevented || e.button || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
      if (!rosterChars().some(function (c) { return c.own; })) return;
      e.preventDefault();
      goPublish(a.getAttribute('href'));
    });
    $('sb-add-all').addEventListener('click', function () {
      var slugs = panelMatches().map(function (c) { return c.slug; })
        .filter(function (x) { return x && bySlug[x] && !sel[x]; });
      if (!slugs.length) { toast('Everything shown is already on the script.'); return; }
      slugs = slugs.slice(0, Math.max(0, SCRIPT_MAX - order.length));
      if (!slugs.length) { toast('A script holds ' + SCRIPT_MAX + ' characters.'); return; }
      if (slugs.length > 30 && !confirm('Add all ' + slugs.length + ' characters the panel is showing?')) return;
      replaceOrder(order.concat(slugs), false, 'add all shown');
      slugs.slice(0, 3).forEach(noteRecent);
      toast('Added ' + slugs.length + ' character' + (slugs.length === 1 ? '' : 's') + '.');
    });
    $('sb-remove-all').addEventListener('click', function () {
      var shown = Object.create(null);
      panelMatches().forEach(function (c) { shown[c.slug] = 1; });
      var keep = order.filter(function (x) { return !shown[x]; });
      var n = order.length - keep.length;
      if (!n) { toast('Nothing shown is on the script.'); return; }
      if (n > 30 && !confirm('Take all ' + n + ' shown characters off the script?')) return;
      replaceOrder(keep, false, 'remove all shown');
      toast('Removed ' + n + ' character' + (n === 1 ? '' : 's') + '.');
    });

    $('sb-script').addEventListener('click', function (e) {
      if (Date.now() < suppressClickUntil) { e.preventDefault(); return; }
      var em = e.target.closest('button[data-empty]');
      if (em) {
        var what = em.getAttribute('data-empty');
        if (what === 'random') randomize();
        else if (what === 'panel') focusSearch();
        else if (what === 'wiki') {
          showTab('import');
          wikiPick.focus();
        } else if (what === 'import') showTab('import');
        return;
      }
      var oe = e.target.closest('[data-own-edit]');
      if (oe) { e.preventDefault(); openOwnChar(oe.getAttribute('data-own-edit')); return; }
      var ta = e.target.closest('button[data-team-act]');
      if (ta) { teamAction(ta.getAttribute('data-team-act'), ta.getAttribute('data-team')); return; }
      var tf = e.target.closest('[data-team-fold]');
      if (tf) {
        var team = tf.getAttribute('data-team-fold');
        prefs.rosterFolded = prefs.rosterFolded || {};
        if (prefs.rosterFolded[team]) delete prefs.rosterFolded[team]; else prefs.rosterFolded[team] = true;
        savePrefs();
        paintRoster();
        return;
      }
      var x = e.target.closest('.sbx-ch-x');
      if (x) { removeSlug(x.getAttribute('data-slug')); return; }
      var pk = e.target.closest('button[data-ch-peek]');
      if (pk) {
        var r = pk.getBoundingClientRect();
        hidePeek();
        showPeek(pk.getAttribute('data-ch-peek'), r.left, r.bottom);
        peekSticky = true;
        return;
      }
      var mv = e.target.closest('button[data-move]');
      if (mv) moveInTeam(mv.getAttribute('data-slug'), mv.getAttribute('data-move'));
    });
    $('sbx-analyse-body').addEventListener('click', function (e) {
      var b = e.target.closest('button[data-add]');
      if (!b) return;
      var slug = b.getAttribute('data-add');
      if (bySlug[slug] && !sel[slug] && !toggle(slug)) toast('Added ' + bySlug[slug].name);
    });
    // the shape popover
    $('sbx-shape-body').addEventListener('click', function (e) {
      var p = e.target.closest('button[data-shape]');
      if (p && window.SBTools) {
        var key = p.getAttribute('data-shape');
        window.SBTools.SHAPES.forEach(function (x) { if (x.key === key) setShape(x.shape); });
        return;
      }
      if (e.target.closest('#sbx-fill')) { fillGaps(); return; }
      var die = e.target.closest('button[data-reroll]');
      if (die) rerollTeam(die.getAttribute('data-reroll'));
    });
    $('sbx-shape-body').addEventListener('change', function (e) {
      if (e.target.matches && e.target.matches('input[data-team]')) setShape(readShapeInputs());
    });
    // notes
    $('sb-notes').addEventListener('input', debounce(function () {
      var v = $('sb-notes').value.slice(0, 4000);
      patchMeta(function (m) { if (v.trim()) m.notes = v; else delete m.notes; }, 'typed');
    }, 350));
    // copy as text
    $('sb-text-fmt').addEventListener('change', function () {
      prefs.text = prefs.text || {};
      prefs.text.format = this.value;
      savePrefs();
      paintTextPreview();
    });
    TEXT_OPTS.forEach(function (k) {
      $('sb-text-' + k).addEventListener('change', function () {
        prefs.text = prefs.text || {};
        prefs.text[k] = this.checked;
        savePrefs();
        paintTextPreview();
      });
    });
    $('sb-text-copy').addEventListener('click', function () { copyText(this); });
    // from this wiki
    wikiPick = window.ToolShell.wikiPicker($('sb-wiki'), {
      onPick: function (p, btn) { loadFromWiki(p.type, p.key, btn); }
    });
    // the peek card
    wirePeek($('sb-add-list'));
    wirePeek($('sb-script'));
    $('sbx-peek').addEventListener('click', function (e) {
      if (e.target.closest('[data-peek-close]')) { hidePeek(); return; }
      var oe = e.target.closest('button[data-peek-own]');
      if (oe) { var os = oe.getAttribute('data-peek-own'); hidePeek(); openOwnChar(os); return; }
      var ao = e.target.closest('button[data-peek-abopen]');
      if (ao) { var rr = $('sbx-peek').getBoundingClientRect(), s0 = ao.getAttribute('data-peek-abopen'); hidePeek(); showPeek(s0, rr.left - 18, rr.top - 14, true); peekSticky = true; return; }
      if (e.target.closest('button[data-peek-absave]')) { hidePeek(); return; }
      var ar = e.target.closest('button[data-peek-abreset]');
      if (ar) {
        var abox = $('sbx-peek').querySelector('[data-peek-ab]');
        if (abox) abox.remove();
        setAbility(ar.getAttribute('data-peek-abreset'), '');
        hidePeek();
        return;
      }
      var sw = e.target.closest('button[data-peek-swap]');
      if (sw) { swapChar(sw.getAttribute('data-peek-swap')); hidePeek(); return; }
      var pn = e.target.closest('button[data-peek-pin]');
      if (pn) { togglePin(pn.getAttribute('data-peek-pin')); hidePeek(); return; }
      var tg = e.target.closest('button[data-peek-toggle]');
      if (tg) {
        var slug = tg.getAttribute('data-peek-toggle');
        if (!toggle(slug)) toast((sel[slug] ? 'Added ' : 'Removed ') + bySlug[slug].name);
        hidePeek();
      }
    });
    $('sbx-peek').addEventListener('mouseleave', function () {
      // Not while a note is being written.
      var ae = document.activeElement;
      if (FINE.matches && !peekSticky && !(ae && (ae.hasAttribute('data-peek-note') || ae.hasAttribute('data-peek-ab')))) hidePeek();
    });
    $('sbx-peek').addEventListener('input', debounce(function () {
      var ta = $('sbx-peek').querySelector('[data-peek-note]');
      if (ta) setCharNote(ta.getAttribute('data-peek-note'), ta.value);
    }, 400));
    $('sbx-peek').addEventListener('keydown', function (e) { if (e.key === 'Escape') { e.stopPropagation(); hidePeek(); } });

    // ── abilities inline instead of behind a chevron ──
    var abil = $('sbx-abilities');
    abil.checked = !!prefs.abilities;
    $('sb-add-list').classList.toggle('abil', !!prefs.abilities);
    abil.addEventListener('change', function () {
      prefs.abilities = this.checked;
      savePrefs();
      $('sb-add-list').classList.toggle('abil', this.checked);
      // The same tick shows the abilities and searches them.
      if ($('sb-filter').value) filterPanel();
    });

    // ── tabs ──
    // Beside the tabs, a way out: it hands the script to Fancy Scripts.
    $('sbx-fancy').addEventListener('click', doFancy);
    $('sbx-grim').addEventListener('click', doGrimoire);

    // ── panel: characters vs saved scripts, width, drawer ──
    $('sbx-wide').addEventListener('click', function () { applyWide(!prefs.wide); });
    wireResize();

    // ── name + author: typed in Details, shown in the bar ──
    var nameSoon = debounce(function () {
      document.title = ((getMeta().name || '').trim() || 'Script Builder') + ' — BOTC HomeBrew Wiki';
      paintBarName();
      paintLibrary();
    }, 250);
    function bindName(id, key, max) {
      $(id).addEventListener('input', function () {
        var v = this.value;
        patchMeta(function (m) {
          var t = v.slice(0, max);
          if (t) m[key] = t; else delete m[key];
        }, 'typed');
        // The twin box, the list and the page title follow once the typing
        // pauses: anything redrawn on a key, another box's value included,
        // cuts the box's own undo up letter by letter.
        nameSoon();
      });
    }
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(function () { fitBarBox('sb-name'); fitBarBox('sb-author'); });
    bindName('sb-name', 'name', 90);
    bindName('sb-author', 'author', 70);
    bindName('sb-name2', 'name', 90);
    bindName('sb-author2', 'author', 70);
    ['sb-name', 'sb-author'].forEach(function (id) {
      $(id).addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === 'Escape') this.blur(); });
      $(id).addEventListener('input', function () { fitBarBox(id); });
    });
    IMG_FIELDS.forEach(function (p) {
      function apply() {
        var v = $(p[0]).value.trim().slice(0, 500);
        var bad = !!v && !/^https:\/\//i.test(v);
        setImgErr(p, bad);
        if (bad) v = '';
        if ((getMeta()[p[2]] || '') !== v) {
          patchMeta(function (m) { if (v) m[p[2]] = v; else delete m[p[2]]; }, 'typed');
        }
        paintExportImages();
        paintJsonPreview();
      }
      $(p[0]).addEventListener('input', debounce(apply, 400));
      $(p[0]).addEventListener('change', apply);
    });
    [['sb-logo-up', 'sb-logo-file', 'exportLogo'], ['sb-bg-up', 'sb-bg-file', 'exportBg']].forEach(function (p) {
      $(p[0]).addEventListener('click', function () {
        if (!cloud.user) { toast('Log in to upload an image, or paste an image link.'); return; }
        $(p[1]).click();
      });
      $(p[1]).addEventListener('change', function () {
        var f = this.files && this.files[0];
        this.value = '';
        if (f) uploadExportImage(f, p[2], $(p[0]));
      });
    });
    $('sb-logo-make').addEventListener('click', function () {
      if (!window.LogoMaker) { toast('The logo maker could not be loaded.'); return; }
      var m = getMeta();
      window.LogoMaker.open({
        canUse: !!cloud.user,
        text: (m.name || '').trim(),
        backdrop: m.exportBg ? localImg(m.exportBg) : '',
        onUse: function (data) { uploadExportData(data, 'exportLogo', $('sb-logo-make'), true); },
        onLogin: function () { location.href = 'login?next=' + encodeURIComponent(location.pathname + location.search); }
      });
    });
    $('sb-bg-make').addEventListener('click', function () {
      if (!window.BgMaker) { toast('The background maker could not be loaded.'); return; }
      window.BgMaker.open({
        canUse: !!cloud.user,
        onUse: function (data) { uploadExportData(data, 'exportBg', $('sb-bg-make')); },
        onLogin: function () { location.href = 'login?next=' + encodeURIComponent(location.pathname + location.search); }
      });
    });
    $('sb-logo-prev').addEventListener('error', function () { this.hidden = true; });
    $('sb-bg-prev').addEventListener('error', function () { this.hidden = true; });

    // ── official-app options ──
    $('sb-hidetitle').addEventListener('change', function () {
      var on = this.checked;
      patchMeta(function (m) { if (on) m.hideTitle = true; else delete m.hideTitle; });
    });
    $('sb-marks').addEventListener('change', function () {
      var on = this.checked;
      patchMeta(function (m) { if (on) m.creatorMarks = true; else delete m.creatorMarks; });
      paintRoster();
    });
    // The live marks (account marks) replace the built-in table.
    if (window.CreatorSymbols && window.CreatorSymbols.load) {
      window.CreatorSymbols.load().then(function (list) {
        if (!list) return;
        if (getMeta().creatorMarks || (view && view.showMarks)) paintRoster();
        if (view && view.showMarks) paintPanelMarks();
      });
    }
    $('sb-almanac').addEventListener('input', debounce(function () {
      var v = $('sb-almanac').value.trim().slice(0, 300);
      patchMeta(function (m) { if (v) m.almanac = v; else delete m.almanac; }, 'typed');
    }, 350));
    $('sb-boot-add').addEventListener('click', function () { addBootRow(''); });

    // ── the toolbar and its overflow menu ──
    var menu = $('sbx-menu'), more = $('sbx-more');
    function closeMenu() { menu.classList.remove('on'); more.setAttribute('aria-expanded', 'false'); }
    more.addEventListener('click', function (e) {
      e.stopPropagation();
      var on = menu.classList.toggle('on');
      more.setAttribute('aria-expanded', on ? 'true' : 'false');
    });
    document.addEventListener('click', function (e) {
      closeMenu();
      // A peek opened from a row's button closes on a click anywhere else.
      if (peekSticky && e.target.isConnected !== false && e.target.closest &&
          !e.target.closest('#sbx-peek') && !e.target.closest('[data-ch-peek]')) hidePeek();
      if (!openPopId) return;
      // A target no longer in the document was re-rendered by its own
      // handler (a preset button inside the popover); that is never a click
      // outside, whatever closest() says about a detached node.
      if (e.target && e.target.isConnected === false) return;
      // [data-pop-keep]: a button that opened a popover from somewhere other
      // than the bar (a menu item, a button inside a tab).
      if (!(e.target.closest && (e.target.closest('.sbx-pop') || e.target.closest('[data-pop]') || e.target.closest('[data-pop-keep]')))) closePops();
    });
    // Popover buttons: each names the popover it opens.
    [].slice.call(document.querySelectorAll('[data-pop]')).forEach(function (b) {
      b.addEventListener('click', function () { togglePop(b.getAttribute('data-pop'), b); });
    });
    [].slice.call(document.querySelectorAll('[data-pop-close]')).forEach(function (b) {
      b.addEventListener('click', closePops);
    });
    $('sbx-popscrim').addEventListener('click', function () { closePops(); hidePeek(); });
    window.addEventListener('resize', placePop);
    $('sbx-undo').addEventListener('click', undo);
    $('sbx-redo').addEventListener('click', redo);

    document.addEventListener('keydown', function (e) {
      var t = e.target;
      // a ticked box or a dragged slider is not typing: Ctrl+Z still undoes
      var typing = t && ((t.tagName === 'INPUT' && !/^(checkbox|radio|range|button)$/.test(t.type)) || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
      var mod = e.ctrlKey || e.metaKey;
      // A dialog over the page has the keyboard to itself.
      if (document.querySelector('dialog[open], .starlit-picker')) return;
      if (e.key === 'Escape') {
        if (peekSlug) { hidePeek(); return; }
        if (openPopId) { closePops(); return; }
        closeMenu();
        if (typing && t.id === 'sb-filter' && t.value) { t.value = ''; t.dispatchEvent(new Event('input', { bubbles: true })); return; }
        closeSide();
        return;
      }
      // Inside a text box the browser's own undo is the one expected.
      if (mod && !typing && (e.key === 'z' || e.key === 'Z')) { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return; }
      if (mod && !typing && (e.key === 'y' || e.key === 'Y')) { e.preventDefault(); redo(); return; }
      if (mod && (e.key === 'k' || e.key === 'K')) { e.preventDefault(); focusSearch(); return; }
      if (!typing && !mod && !e.altKey && e.key === '/') { e.preventDefault(); focusSearch(); return; }
      if (!typing && !mod && !e.altKey && /^[1-9]$/.test(e.key)) {
        var tb = tabs.names[Number(e.key) - 1];
        if (tb) { e.preventDefault(); showTab(tb); }
      }
    });
    menu.addEventListener('click', function (e) {
      var b = e.target.closest('button[data-do]');
      if (!b) return;
      closeMenu();
      ACTIONS[b.getAttribute('data-do')](b);
    });

    $('sb-export').addEventListener('click', function () { doExport(); });
    $('sb-copy').addEventListener('click', function () { doCopy(this); });
    $('sb-share').addEventListener('click', function () { doShare(this); });
    $('sb-share-notes').addEventListener('change', paintShareWhat);
    paintShareWhat();
    $('sb-fancy').addEventListener('click', function () { doFancy(); });
    $('sb-import').addEventListener('click', function () { $('sb-import-file').click(); });
    $('sb-randomize').addEventListener('click', randomize);
    $('sb-sort').addEventListener('click', function () {
      if (order.length) replaceOrder(window.sortRosterSAO(order, bySlug), false, 'sort');
    });
    function importText(t, btn) {
      t = String(t || '').trim();
      if (!t) return false;
      var link = t.charAt(0) !== '[' && t.charAt(0) !== '{' ? wikiLinkIn(t) : null;
      if (link) loadFromWiki(link.type, link.key, btn); else importScript(t);
      return true;
    }
    $('sb-paste-go').addEventListener('click', function () {
      if (!importText($('sb-paste').value, this)) { alert('Paste script JSON or a wiki link into the box first.'); return; }
      $('sb-paste').value = '';
    });
    // One tap on a phone instead of a long press into the box.
    $('sb-paste-clip').addEventListener('click', function () {
      var btn = this;
      if (!navigator.clipboard || !navigator.clipboard.readText) { toast('This browser cannot read the clipboard. Paste into the box instead.', 3200); return; }
      navigator.clipboard.readText().then(function (t) {
        if (!importText(t, btn)) toast('The clipboard holds no script JSON or wiki link.', 3200);
      }, function () { toast('Clipboard access was refused. Paste into the box instead.', 3600); });
    });
    $('sb-import-file').addEventListener('change', function (e) {
      var f = e.target.files[0];
      if (!f) return;
      var fr = new FileReader();
      fr.onload = function (ev) { importScript(ev.target.result); };
      fr.readAsText(f);
      e.target.value = '';
    });
    $('sb-night-reset').addEventListener('click', function () {
      setNightOrder(null);
      nightDirty = true;
      ensurePane();
    });

    // ── credits ──
    var cd = $('sb-credits-detail');
    cd.checked = creditsDetailed();
    cd.addEventListener('change', function () {
      try { localStorage.setItem(CREDITS_KEY, this.checked ? '1' : '0'); } catch (e) { /* fine */ }
      paintCredits();
      paintJsonPreview();
    });

    // ── the library panel ──
    $('sbx-lib-q').addEventListener('input', debounce(paintLibrary, 130));
    $('sbx-lib-save').addEventListener('click', saveCurrentToLibrary);
    $('sbx-lib-new').addEventListener('click', newScript);
    $('sbx-lib-backup').addEventListener('click', backupLibrary);
    $('sbx-lib-restore').addEventListener('click', function () { $('sbx-lib-file').click(); });
    $('sbx-lib-file').addEventListener('change', function (e) {
      var f = e.target.files[0];
      if (!f) return;
      var fr = new FileReader();
      fr.onload = function (ev) { restoreLibrary(ev.target.result); };
      fr.readAsText(f);
      e.target.value = '';
    });

    // ── the night and jinx tabs' own options ──
    var nv = nightView();
    $('sb-night-rem').checked = nv.reminders;
    [['sb-night-rem', 'reminders']].forEach(function (pair) {
      $(pair[0]).addEventListener('change', function () {
        prefs.night = prefs.night || {};
        prefs.night[pair[1]] = this.checked;
        savePrefs();
        if (nightUI) nightUI.render();
      });
    });
    $('sb-jinx-icons').checked = !(prefs.jinx && prefs.jinx.icons === false);
    $('sb-jinx-icons').addEventListener('change', function () {
      prefs.jinx = prefs.jinx || {};
      prefs.jinx.icons = this.checked;
      savePrefs();
      if (jinxUI) jinxUI.render();
    });
    $('sb-jinx-copy').addEventListener('click', function () { copyPlain(jinxText(), this, 'there are no jinxes on this script'); });

    // ── export options ──
    $('sb-json-details').addEventListener('toggle', paintJsonPreview);

    // ── arranging ──
    wireArrange();
    $('sbx-lib-list').addEventListener('click', function (e) {
      var b = e.target.closest('button[data-act]');
      if (!b) return;
      var id = b.closest('.sbx-lib-item').getAttribute('data-id');
      var act = b.getAttribute('data-act');
      if (act === 'open') loadEntry(id);
      else if (act === 'rename') renameEntry(id);
      else if (act === 'dup') duplicateEntry(id);
      else if (act === 'del') deleteEntry(id);
    });

    window.addEventListener('storage', function (e) {
      if (e.key === LIB_KEY) { paintLibrary(); settle(); return; }
      if (e.key === SCRIPT_KEY || e.key === META_KEY) shareChanged(e.key);
    });
    // Back to this tab: the shared copy is this tab's script again, so a
    // character page's "Add to Script" and Publish both reach it.
    function claim() {
      if (document.visibilityState === 'hidden') return;
      var own = shareOwner();
      if (own.tab && own.tab !== TAB_ID) writeShared();
    }
    document.addEventListener('visibilitychange', claim);
    window.addEventListener('focus', claim);
    // A search result's Add to Script button (assets/card-actions.js) writes
    // the shared key in THIS tab, where no storage event fires, and says so
    // with botc-script-change. The change is applied to this tab's own
    // roster (the shared key may hold another tab's script), through
    // replaceOrder so it can be undone like any other add.
    window.addEventListener('botc-script-change', function (e) {
      var d = (e && e.detail) || {};
      var list;
      if (d.slug) {
        list = order.filter(function (s) { return s !== d.slug; });
        if (d.on) list.push(d.slug);
      } else {
        var arr = readJSON(SCRIPT_KEY, []);
        list = Array.isArray(arr) ? arr.filter(function (s) { return typeof s === 'string'; }) : [];
      }
      if (list.join('\n') === order.join('\n')) { writeShared(); return; }
      var c = d.slug && bySlug[d.slug];
      replaceOrder(list, false, (d.on ? 'add ' : 'remove ') + (c ? c.name : 'a character'));
      writeShared();
    });
  }

  /* The shared copy changed in another tab (see writeShared). */
  var foreignSaid = '';
  function shareChanged(key) {
    var own = shareOwner();
    var m = readJSON(META_KEY, {});
    if (!m || typeof m !== 'object' || Array.isArray(m)) m = {};
    var arr = readJSON(SCRIPT_KEY, []);
    var list = Array.isArray(arr) ? arr.filter(function (s) { return typeof s === 'string'; }) : [];
    var cur = getMeta();
    if (own.tab && own.tab !== TAB_ID) {
      // Another builder tab. The same saved script: take all of it.
      if (own.lib && cur.libId && own.lib === cur.libId) {
        if (JSON.stringify(m) === metaStr && list.join('\n') === order.join('\n')) return;
        adoptShared(m, list, 'changes from another tab', 'Updated from another tab.');
        noteSeen(cur.libId, contentKey(list, m));   // the other tab saves it
        return;
      }
      // A different script: this tab keeps its own, and says so once.
      if (foreignSaid !== (own.lib || '-') && document.visibilityState !== 'hidden') {
        foreignSaid = own.lib || '-';
        toast('Another tab opened a different script. This tab keeps ' + ((cur.name || '').trim() || 'its own') + '.', 3600);
      }
      return;
    }
    // A page that is not the builder (a character page's Add to Script, the
    // publish page) changed this tab's script.
    if (key === SCRIPT_KEY) {
      if (list.join('\n') === order.join('\n')) return;
      replaceOrder(list, false, 'add from another page');
      toast('The script changed on another page.');
    } else if (JSON.stringify(m) !== metaStr && (!m.libId || !cur.libId || m.libId === cur.libId)) {
      adoptShared(m, order.slice(), 'changes from another page', 'The script changed on another page.');
    }
  }
  var adoptUntil = 0;
  function adoptShared(m, list, label, msg) {
    // A sentence typed in the other tab arrives letter by letter: one step.
    if (Date.now() > adoptUntil) mark(label);
    adoptUntil = Date.now() + 5000;
    metaStr = JSON.stringify(m);
    syncOwnChars(m);
    primeForm();
    replaceOrder(list, true);
    paintLibrary();
    toast(msg);
  }

  // What a script may change about a wiki character, as the Token Tool reads it.
  var TOKEN_FIELDS = ['ability', 'name', 'reminders', 'remindersGlobal', 'firstNightReminder', 'otherNightReminder'];
  var ACTIONS = {
    details: function () { showTab('meta'); },
    tokens: function () {
      if (!notEmpty()) return;
      if (!cardReady) { withCards(ACTIONS.tokens); return; }
      // Keep wiki slugs for editable wiki tokens. Send script-only
      // characters through the Token Tool's full JSON importer.
      var slugs = order.filter(function (x) { return x.indexOf(OWN_PREFIX) !== 0; });
      var own = withAbilities(rosterChars().filter(function (c) { return c.own; }));
      var key = uid();
      var data = { slugs: slugs, extra: own.map(function (c) {
        return Object.assign({}, window.buildSchema(c), { id: c.slug });
      }) };
      // A wiki character this script rewrote travels as the fields that
      // differ from its page (the Token Tool reads `overrides`).
      var overrides = {};
      withAbilities(rosterChars().filter(function (c) { return !c.own; })).forEach(function (c) {
        var page = bySlug[c.slug];
        if (!page || page === c) return;
        var diff = {};
        TOKEN_FIELDS.forEach(function (k) {
          if (c[k] !== undefined && JSON.stringify(c[k]) !== JSON.stringify(page[k])) diff[k] = c[k];
        });
        if (Object.keys(diff).length) overrides[c.slug] = diff;
      });
      if (Object.keys(overrides).length) data.overrides = overrides;
      try { localStorage.setItem(session.key('botc_tokens_' + key), JSON.stringify(data)); }
      catch (e) { alert('The browser blocked storage.'); return; }
      window.open('tokens?from=' + key, '_blank');
    },
    'import': function () { showTab('import'); },
    sort: function () { $('sb-sort').click(); },
    arrange: function () { $('sbx-arrange').click(); },
    fancy: function () { doFancy(); },
    grimoire: function () { doGrimoire(); },
    save: function () { saveCurrentToLibrary(); },
    'new': function () { newScript(); },
    clear: function () {
      if (!order.length) return;
      if (!confirm('Remove every character from this script?\n\nThe name and the details are kept.')) return;
      replaceOrder([], false, 'clear the script');
    }
  };

  /* Randomize draws from whatever the panel's own filter box currently
     shows — a reader who ticked a tag, a creator or a team chip expects it to
     pick from that narrowed pool, not silently reach past it into the whole
     roster. It is panelMatches(), the list the panel draws from, so it
     cannot disagree with the panel, and it counts the matches no Show more
     has drawn yet. Before the panel is built, every homebrew character is
     the pool. */
  function visibleSidebarChars() {
    if (!panelChars.length) return allChars.slice();
    return panelMatches().filter(function (c) { return !c.official; });
  }

  /* Homebrew only, deliberately: 180-odd official characters in the pool
     would swamp a random homebrew script. Add officials by hand. (Official
     rows never carry data-source="homebrew", so visibleSidebarChars()
     leaves them out whatever the Source chip says.) The draw goes to the
     script's SHAPE — see SBTools.randomPlan. */
  function shapeWanted() {
    var sh = shape();
    return sh && window.SBTools ? window.SBTools.shapeTotal(sh) : 0;
  }
  /* Random needs a target to draw to: with "No targets" it would empty the
     script. The button says so instead (paintRandom keeps it in step). */
  function paintRandom() {
    var b = $('sb-randomize');
    if (!b) return;
    var none = !shapeWanted();
    b.setAttribute('aria-disabled', none ? 'true' : 'false');
    b.classList.toggle('sbx-off', none);
    b.title = none ? 'Random needs a shape: set how many of each team' : 'Random: draw a script to the shape';
  }
  var lastRandom = null;
  function randomize() {
    if (!allChars.length || !window.SBTools) return;
    if (!shapeWanted()) {
      toast('Set a shape first: how many of each team.');
      // After this click has finished, or the outside-click rule shuts it.
      setTimeout(function () { paintShape(); openPop('sbx-shape', $('sbx-shape-btn')); }, 0);
      return;
    }
    var pool = visibleSidebarChars();
    if (!pool.length) { alert('No homebrew characters match your current filters.'); return; }
    var plan = window.SBTools.randomPlan(pool, shape());
    var n = plan.slugs.length;
    if (!n) { toast('Nothing in the panel fits this shape.'); return; }
    // Asked once: pressing it again only replaces the last random one.
    var again = order.length > 0 && order.join() === lastRandom;
    if (order.length && !again && !confirm('Replace this script with ' + n + ' random character' + (n === 1 ? '' : 's') + '?')) return;
    if (order.length && !again) {
      // A new script: publishing it must not land on the old one's page, so
      // the old one goes to its saved copy and only the shape carries over.
      syncLibrary();
      mark('random script');
      anotherScript();
      var was = getMeta();
      setMeta(was.shape ? { shape: was.shape } : {});
      primeForm();
      replaceOrder(plan.slugs, true);
    } else replaceOrder(plan.slugs, false, 'random script');
    lastRandom = order.join();
    var shortBits = Object.keys(plan.short).map(function (t) { return plan.short[t] + ' ' + window.SBTools.TEAM_LABEL[t]; });
    if (shortBits.length) toast('The panel is short of ' + shortBits.join(', ') + ' for this shape.', 3200);
  }

  // ══════════════════════════════════════════════════════════════════════
  //  Boot
  // ══════════════════════════════════════════════════════════════════════
  /* ── The feed cache ────────────────────────────────────────────────────
     A return visit used to wait on a network round trip for both feeds
     before it could draw anything — the browser revalidates them on every
     load (they are `private, max-age=0`), so even an unchanged feed cost
     the RTT to the Worker and back before the roster appeared. Now every
     feed is also kept in the Cache API (`caches`, a plain store this page
     owns; the HTTP cache's own rules do not reach it): the copy from the
     LAST visit paints the page at once, the fresh one is fetched
     alongside and stored for next time, and `reconcile()` merges whatever
     changed into the objects already on screen. Nothing is trusted
     without the fresh feed: `cardReady` — what the export waits on — is
     set by the fresh card feed, or by the cached one only once the
     network has actually failed. No `caches` (an http:// origin that is
     not localhost, an old private-mode Safari): plain fetches, as before. */
  var FEED_CACHE = 'botc-sb-feeds-1';
  var cacheP = null;
  function feedCache() {
    if (cacheP) return cacheP;
    cacheP = (typeof caches !== 'undefined' && caches.open)
      ? caches.open(FEED_CACHE).catch(function () { return null; })
      : Promise.resolve(null);
    return cacheP;
  }
  /* cachedJSON(url) -> {fast, fresh}: `fast` resolves with the copy from the
     last visit (null when there is none), `fresh` with the network's. */
  function cachedJSON(url) {
    // With a copy it can build on, only what changed since (feed-changes.js).
    // Not the grid: the page's head has already asked for all of it.
    var changes = !/fields=grid$/.test(url) && window.FeedChanges, some = changes && changes.open(url);
    if (some) {
      var now = some.rows.then(function (rows) { return rows || plainJSON(url).fresh; });
      now.catch(function () { /* reported by whoever waits on it */ });
      return { fast: some.fast, fresh: now };
    }
    return plainJSON(url);
  }
  function plainJSON(url) {
    var cp = feedCache();
    var fast = cp.then(function (cache) {
      if (!cache) return null;
      return cache.match(url).then(function (r) { return r ? r.json() : null; }).catch(function () { return null; });
    });
    var fresh = fetch(url).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      var copy = r.clone();
      cp.then(function (cache) { if (cache) return cache.put(url, copy).then(function () { if (window.FeedChanges) window.FeedChanges.stored(url, r); }); })
        .catch(function () { /* quota, or a response it will not keep */ });
      return r.json();
    });
    // A caller that took the cached copy never looks at `fresh`, so its
    // failure would surface as an unhandled rejection; this marks it handled
    // without hiding it from a caller that does wait on it.
    fresh.catch(function () { /* reported by whoever waits on it */ });
    return { fast: fast, fresh: fresh };
  }
  /* The cached copy if there is one, else the network's. For the files that
     change a few times a year (the official roster) that is all the page
     needs: this visit draws from the last one, the next visit gets the
     fresh one the store just took. */
  function firstOf(cj) {
    return cj.fast.then(function (d) { return d != null ? d : cj.fresh; });
  }

  function loadOfficial() {
    return Promise.all([
      firstOf(cachedJSON('assets/roles.json')),
      firstOf(cachedJSON('assets/night-order.json')).catch(function () { return null; }),
      // Jinxes between two official characters ride the official objects,
      // so the Jinxes tab lists them like any other (official-roles.js).
      firstOf(cachedJSON('assets/official-jinxes.json')).catch(function () { return null; })
    ]).then(function (both) {
      var tags = window.OFFICIAL_TAGS || {};   // official-tags.js, what the character lists show
      window.OfficialRoles.buildOfficialRoles(both[0], both[1], both[2]).forEach(function (c) {
        c.tags = (Object.prototype.hasOwnProperty.call(tags, c.id) && tags[c.id]) || '';
        officialChars.push(c);
        bySlug[c.slug] = c;
      });
      // The official half of the jinx registries: a jinx naming an official
      // character resolves to it (icon, name, the official wiki) before any
      // homebrew page sharing the name — the same order every page uses.
      if (window.slugId && window.setOfficialIconUrls && window.setOfficialNames) {
        var icons = {}, names = {};
        (both[0] || []).forEach(function (r) {
          if (!r || !r.id) return;
          if (r.image && /^https?:\/\//.test(r.image)) {
            icons[window.slugId(r.id)] = r.image;
            if (r.name) icons[window.slugId(r.name)] = r.image;
          }
          if (r.name) { names[window.slugId(r.id)] = r.name; names[window.slugId(r.name)] = r.name; }
        });
        window.setOfficialIconUrls(icons);
        window.setOfficialNames(names);
      }
      // Dusk, the minion and demon info steps, and dawn — without them the
      // export writes no night sequence at all rather than an incomplete one.
      if (window.PageRender && both[1]) window.PageRender.setNightMeta(both[1].meta);
    }).catch(function () { /* officials just will not resolve */ });
  }

  /* Two feeds, in parallel, and whichever lands first draws the page:
       ?fields=grid  what a row needs to be drawn — a third of the bytes
       ?fields=card  the same characters with the schema fields the export,
                     the night order and the jinxes need
     Both are edge-cached, so on a good connection the card feed is often
     first and the grid is never used; on a phone the grid can be on
     screen a second or two before the card arrives. The card rows are
     merged INTO the objects already on the page (Object.assign), so the
     panel's rows and the roster keep pointing at the same characters. */
  var cardReady = false, cardWaiters = [];
  function withCards(fn) {
    if (cardReady) { fn(); return; }
    toast('Still loading the character details…');
    cardWaiters.push(fn);
  }
  function perfMark(name) { try { performance.mark('sb:' + name); } catch (e) { /* fine */ } }

  var feedSource = '';   // 'cache' | 'network' — what drew the first paint
  var panelState = '';   // '' | 'pending' | 'building' | 'done'
  function start() {
    var official = loadOfficial();
    var grid = cachedJSON('characters.json?fields=grid');
    var card = cachedJSON('characters.json?fields=card');
    var gridP = grid.fresh.catch(function () { return null; });
    var cardP = card.fresh;
    var painted = false, paintedFromCard = false;

    function firstPaint(list, from) {
      painted = true;
      feedSource = from || 'network';
      allChars = list || [];
      // The feed is in the order the pages were made, oldest first, which is
      // what the panel's "Recently added" sort reads (data-order, highest
      // first). The official roster sits under everything homebrew.
      allChars.forEach(function (c, i) { bySlug[c.slug] = c; c._ord = i + 1; });
      officialChars.forEach(function (c, i) { c._ord = -1000 + i; });
      syncOwnChars(getMeta());
      registries();

      var params = new URLSearchParams(location.search);
      // Legacy edit links (script?s={slug}) live on the publish page now.
      var editSlug = params.get('s');
      if (editSlug) {
        location.replace('publish-script?s=' + encodeURIComponent(editSlug));
        return false;
      }
      var shareRaw = params.get('share');
      if (shareRaw) applyShare(shareRaw);
      // Fancy Scripts handing its roster back (the mirror of the Fancy
      // Sheet button): the JSON waits in localStorage and is read once.
      if (params.get('from') === 'fancy') {
        var handed = '';
        try { handed = localStorage.getItem(session.key('botc_builder_incoming')) || ''; localStorage.removeItem(session.key('botc_builder_incoming')); } catch (e) { handed = ''; }
        history.replaceState(null, '', location.pathname);
        if (handed) setTimeout(function () { applyIncoming(handed); }, 0);
      }

      rosterCache = null;
      paintCounts();
      paintRandom();
      paintRoster();
      paintPicks();
      paintLibrary();
      perfMark('roster');
      // Either pane may already have been mounted against an empty
      // roster while the fetch was in flight.
      nightDirty = jinxDirty = analyseDirty = true;
      ensurePane();
      settle();
      /* The panel is a few hundred rows and takes a beat to build, so it is left
         until after the browser has painted: what the reader came back for
         is their script, and it is on screen before the list starts. rAF
         then setTimeout, because an rAF callback alone still runs before
         that paint. */
      panelState = 'pending';
      requestAnimationFrame(function () {
        setTimeout(function () {
          perfMark('panel-start');
          panelState = 'building';
          buildAddList(function () {
            perfMark('panel-done');
            panelState = 'done';
            paintJinxHints();
            perfMark('filters');
          });
        }, 0);
      });
      return true;
    }
    /* The fresh feed against the copy the page was drawn from. Rows are
       matched by slug and compared by `v` (the row's version, stamped by
       the Worker); the seed feed carries none, so it falls back to the
       rows themselves. A changed row is REPLACED in its object — keys the
       fresh row no longer carries are deleted, or a jinx taken off a page
       would live on here — and the panel is rebuilt only when something
       actually moved: a rebuild takes the filter box down with it, and on
       a return visit the usual answer is that nothing has. */
    function rowChanged(have, row) {
      if (have.v && row.v) return have.v !== row.v;
      return JSON.stringify(sortedKeys(row)) !== JSON.stringify(sortedKeys(have));
    }
    function sortedKeys(o) {
      var out = {};
      Object.keys(o).sort().forEach(function (k) { if (k.charAt(0) !== '_') out[k] = o[k]; });
      return out;
    }
    function replaceInto(have, row) {
      Object.keys(have).forEach(function (k) { if (k.charAt(0) !== '_' && !(k in row)) delete have[k]; });
      Object.assign(have, row);
    }
    // `thin`: the page was drawn from the last visit's GRID feed, whose rows
    // have no night order or reminders, so every row takes the card fields
    // even when its version has not moved.
    function reconcile(list, thin) {
      var fresh = Object.create(null), added = [], removed = [], changed = 0;
      (list || []).forEach(function (r) { if (r && r.slug) fresh[r.slug] = r; });
      allChars.forEach(function (c) {
        var row = fresh[c.slug];
        if (!row) { removed.push(c.slug); return; }
        if (rowChanged(c, row)) { changed++; replaceInto(c, row); }
        else if (thin) Object.assign(c, row);
      });
      (list || []).forEach(function (row) {
        if (!row || !row.slug || bySlug[row.slug]) return;
        row._ord = allChars.length + 1;
        allChars.push(row);
        bySlug[row.slug] = row;
        added.push(row.slug);
      });
      if (removed.length) {
        var gone = Object.create(null);
        removed.forEach(function (sl) { gone[sl] = 1; delete bySlug[sl]; });
        allChars = allChars.filter(function (c) { return !gone[c.slug]; });
      }
      if (!added.length && !removed.length && !changed) { perfMark('reconcile-same'); if (thin) detailsIn(); return; }
      perfMark('reconcile-changed');
      registries();
      rosterCache = null;
      paintCounts();
      paintRoster();
      paintPicks();
      nightDirty = jinxDirty = analyseDirty = true;
      ensurePane();
      settle();
      // The panel: rebuilt from the objects as they now are, unless the
      // first build has not started yet, in which case it will read them.
      if (panelState && panelState !== 'pending') {
        panelState = 'building';
        buildAddList(function () {
          panelState = 'done';
          paintJinxHints();
        });
      }
      if (added.length || removed.length) {
        var bits = [];
        if (added.length) bits.push(added.length + ' new character' + (added.length === 1 ? '' : 's'));
        if (removed.length) bits.push(removed.length + ' taken down');
        toast('Changed since your last visit: ' + bits.join(', ') + '.', 3200);
      }
    }
    function registries() {
      // The jinx resolver's wiki registry — one keying rule for every jinx
      // lookup, shared with the Worker's own index (window.jinxCharIndex
      // owns the order) — so a jinx typed as a name finds its page, and the
      // peek card and the Analyse tab can say who it is with.
      if (window.setWikiChars && window.jinxCharIndex) {
        try { window.setWikiChars(window.jinxCharIndex(allChars).byKey); } catch (e) { /* fine */ }
      }
    }
    function upgrade(list) {
      // The card rows, merged into the objects the page already holds.
      var known = Object.create(null);
      allChars.forEach(function (c) { known[c.slug] = c; });
      (list || []).forEach(function (row) {
        if (!row || !row.slug) return;
        var have = known[row.slug];
        if (have) { Object.assign(have, row); return; }
        // Published since the grid was cached: a new character.
        row._ord = allChars.length + 1;
        allChars.push(row);
        bySlug[row.slug] = row;
        known[row.slug] = row;
      });
      detailsIn();
    }
    // The card fields are on the objects the page holds: draw what reads them.
    function detailsIn() {
      registries();
      rosterCache = null;
      paintRoster();
      nightDirty = jinxDirty = analyseDirty = true;
      ensurePane();
      settle();
    }

    function releaseWaiters() {
      cardReady = true;
      paintJsonSoon();
      var w = cardWaiters; cardWaiters = [];
      w.forEach(function (fn) { try { fn(); } catch (e) { /* one waiter must not stop the rest */ } });
    }
    // The copy from the last visit, whichever feed left one — the card
    // feed for choice, since it holds everything the page can need.
    var cacheTried = Promise.all([official, card.fast, grid.fast]).then(function (all) {
      if (painted) return;
      var list = all[1] && all[1].length ? all[1] : (all[2] && all[2].length ? all[2] : null);
      if (!list) return;
      perfMark('feed-cache');
      paintedFromCard = list === all[1];
      firstPaint(list, 'cache');
    }).catch(function () { /* the network copies are still coming */ });
    Promise.all([official, gridP]).then(function (both) {
      perfMark('feed-grid');
      if (!painted && both[1] && both[1].length) firstPaint(both[1]);
    }).catch(function () { /* the card feed is still coming */ });
    Promise.all([official, cardP]).then(function (both) {
      perfMark('feed-card');
      var list = both[1] || [];
      if (!painted) { if (firstPaint(list) === false) return; }
      else if (feedSource === 'cache') reconcile(list, !paintedFromCard);
      else upgrade(list);
      releaseWaiters();
    }).catch(function () {
      // A refused connection fails at once — before the cache has even been
      // read — so the verdict waits for that attempt to settle.
      cacheTried.then(function () {
        if (!painted) { $('sb-add-list').innerHTML = '<p class="sbx-note">Could not load the characters. Check your connection and reload.</p>'; cardWaiters = []; return; }
        if (feedSource === 'cache' && paintedFromCard) {
          // Offline, or the Worker is down: the last visit's card feed is
          // the whole of what the export needs, so the page goes on working.
          toast('The wiki could not be reached. Showing the characters from your last visit.', 4500);
          releaseWaiters();
          return;
        }
        toast('Character details could not be loaded. Exports are off until you reload.', 4000);
        cardWaiters = [];
      });
    });
  }

  /* The id style of a shared script, as the Worker cleans it on a save
     (sanitizeExportIds): the default is stored as nothing. */
  function cleanExportIds(v) {
    if (!v || typeof v !== 'object') return null;
    var out = {};
    out.mode = (window.EXPORT_ID_MODES || []).some(function (m) { return m.key === v.mode; }) ? v.mode : 'short';
    ['prefix', 'suffix'].forEach(function (k) {
      var a = window.exportAffix(v[k]);
      if (a) out[k] = a;
    });
    return out.mode === 'short' && !out.prefix && !out.suffix ? null : out;
  }
  function applyShare(raw) {
    try {
      var sh = decodeShare(raw);
      // The link's own script-only characters first, cleaned like any made
      // here, so their slugs count as known below.
      var shOwn = {}, rawOwn = sh.m && sh.m.ownChars && typeof sh.m.ownChars === 'object' ? sh.m.ownChars : {};
      Object.keys(rawOwn).slice(0, SCRIPT_MAX).forEach(function (k) {
        if (k.indexOf(OWN_PREFIX) === 0 && /^[\w-]{1,40}$/.test(k)) shOwn[k] = ownEntry(rawOwn[k]);
      });
      // A slug this page has no character for is kept, as an import keeps
      // it: the list on screen may be the cached one, older than the link.
      var incoming = (Array.isArray(sh.c) ? sh.c : []).filter(function (slug) {
        return typeof slug === 'string' && (bySlug[slug] || shOwn[slug] || (slug.indexOf(OWN_PREFIX) !== 0 && /^[a-z0-9][a-z0-9_-]{0,99}$/.test(slug)));
      }).slice(0, SCRIPT_MAX);
      if (incoming.length &&
          (!order.length ||
           confirm('Load the shared script (' + incoming.length + ' characters)?\n\n' + keptNote()))) {
        if (order.length) syncLibrary();
        mark('load the shared script');
        anotherScript();
        var m = {};
        if (sh.n) m.name = String(sh.n).slice(0, 90);
        if (sh.a) m.author = String(sh.a).slice(0, 70);
        if (sh.m && typeof sh.m === 'object') {
          SHARE_KEYS.concat(['notes', 'charNotes']).forEach(function (k) {
            if (sh.m[k] != null) m[k] = sh.m[k];
          });
          m.exportIds = cleanExportIds(m.exportIds);
          if (!m.exportIds) delete m.exportIds;
          if (m.creatorMarks !== true) delete m.creatorMarks;
          if (m.grimoire && (typeof m.grimoire !== 'object' || Array.isArray(m.grimoire))) delete m.grimoire;
          if (m.charNotes && typeof m.charNotes !== 'object') delete m.charNotes;
          if (m.abilities && typeof m.abilities !== 'object') delete m.abilities;
          if (Object.keys(shOwn).length) m.ownChars = shOwn; else delete m.ownChars;
          ['exportLogo', 'exportBg', 'almanac'].forEach(function (k) {
            if (typeof m[k] !== 'string' || !/^https:\/\//i.test(m[k])) delete m[k]; else m[k] = m[k].slice(0, 500);
          });
          if (typeof m.notes === 'string') m.notes = m.notes.slice(0, 4000); else delete m.notes;
          if (Array.isArray(m.bootlegger)) m.bootlegger = m.bootlegger.slice(0, 20).map(function (r) { return String(r).slice(0, 300); });
          else delete m.bootlegger;
        }
        setMeta(m);
        primeForm();
        replaceOrder(incoming, true);
      }
    } catch (e) { /* a malformed share payload just leaves the builder alone */ }
    history.replaceState(null, '', location.pathname);
  }

  // The panel and tab the reader left it on.
  function restoreLayout() {
    if (prefs.side_w) setSideWidth(prefs.side_w, false);
    if (prefs.wide) applyWide(true);
    if (prefs.side === 'lib') showSide('lib', true);
    if (prefs.tab && prefs.tab !== 'script') showTab(prefs.tab);
  }

  loadCurrent();
  // What the shared copy was last saved as (see seenVer).
  (function () {
    var own = shareOwner(), id = getMeta().libId;
    if (id && own.lib === id && own.base) noteSeen(id, own.base);
  })();
  applyView();
  primeForm();
  wire();
  mountView();
  mountIds();
  primeForm();
  paintHistory();
  // A small console / test-harness handle (the same idea as
  // window.FancyScripts): read the state, drive the undo stack, no DOM.
  // The fold headings answer the keyboard as they answer a click.
  document.addEventListener('keydown', function (e) {
    if ((e.key !== 'Enter' && e.key !== ' ') || !e.target.matches || !e.target.matches('[data-team-fold], .sbx-add-grouphead')) return;
    e.preventDefault();
    e.target.click();
  });

  window.ScriptBuilder = {
    order: function () { return order.slice(); },
    meta: getMeta,
    view: function () { return view; },
    undo: undo, redo: redo,
    history: function () { return { undo: hist.undo.length, redo: hist.redo.length }; },
    ready: function () { return cardReady; },
    source: function () { return feedSource; }
  };
  syncTopbarHeight();
  window.addEventListener('resize', syncTopbarHeight);
  // The bar's height depends on two images; measure again once they are in.
  window.addEventListener('load', syncTopbarHeight);
  restoreLayout();
  start();
  cloudStart();
});
