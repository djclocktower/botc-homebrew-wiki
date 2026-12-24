/* One parsed public response per URL and document. Never reuse private feeds. */
(function () {
  'use strict';
  var pending = new Map(), scripts = new Map(), early = null;
  function json(path) {
    var url = new URL(path, document.baseURI);
    var shared = url.origin === location.origin &&
      (/^\/(characters|scripts|collections)\.json$/.test(url.pathname) || url.pathname === '/api/home' ||
        url.pathname === '/api/search-index') &&
      !url.searchParams.has('drafts');
    var key = url.href;
    if (shared && pending.has(key)) return pending.get(key);
    var request = taken(url).fresh.then(function (data) {
      if (/^\/(characters|scripts|collections)\.json$/.test(url.pathname) && !Array.isArray(data)) throw new Error('Invalid feed');
      if (url.pathname === '/api/home' && (!data || !data.stats)) throw new Error('Invalid homepage data');
      return data;
    }).catch(function (error) {
      if (pending.get(key) === request) pending.delete(key);
      throw error;
    });
    if (shared) pending.set(key, request);
    return request;
  }
  /* The character feeds are kept here between visits, with their ETag, so a
     reader who comes back after somebody saved a page asks only for the rows
     that changed (`since`; the format is in worker/feed-patch.js). Whatever
     goes wrong (no copy, no Cache Storage, a patch that does not add up to the
     feed the server hashed, a dropped connection) ends in the plain request.
     Only the two public feeds, by exact address: never ?drafts=1.
     localStorage botc_feed:{fields} holds the copy's ETag, so the request can
     leave before the copy has been read, and the pages that preload the grid
     know before their first script whether there is one. */
  var FEED_STORE = 'botc-sb-feeds-1';   // the Script Builder's, from before it was shared
  var KEPT = /^\/characters\.json\?fields=(grid|card)$/;
  function keptName(url) {
    var m = url.origin === location.origin && KEPT.exec(url.pathname + url.search);
    return m && typeof caches !== 'undefined' && window.crypto && crypto.subtle ? 'botc_feed:' + m[1] : '';
  }
  function copyTag(name) { try { return localStorage.getItem(name) || ''; } catch (e) { return ''; } }
  function markCopy(name, etag) {
    try { if (etag) localStorage.setItem(name, etag); else localStorage.removeItem(name); } catch (e) {}
  }
  function keepCopy(name, key, response) {
    var etag = response.headers.get('ETag');
    return caches.open(FEED_STORE).then(function (c) { return c.put(key, response); })
      .then(function () { markCopy(name, etag); }, function () { /* no room: the older copy stays, if there is one */ });
  }
  // The kept copy, { etag, bytes }, or null.
  function readCopy(key) {
    return caches.open(FEED_STORE).then(function (c) { return c.match(key); }).then(function (r) {
      return r ? r.arrayBuffer().then(function (body) { return { etag: r.headers.get('ETag'), bytes: new Uint8Array(body) }; }) : null;
    }).catch(function () { return null; });
  }
  // { kept, fresh }: the copy from the last visit, and the feed as it is now.
  function load(url) {
    var name = keptName(url), kept = name ? readCopy(url.href) : Promise.resolve(null), tag = name && copyTag(name);
    return { kept: kept, fresh: !tag ? loadWhole(url, name)
      : loadChanges(url.href, name, kept, tag).catch(function () { return null; })
        .then(function (data) { return data || loadWhole(url, name); }) };
  }
  function loadWhole(url, name) {
    return fetch(url.href, { credentials: 'same-origin' }).then(function (r) {
      if (!r.ok) throw new Error('Could not load data (' + r.status + ')');
      if (name && r.headers.get('ETag')) keepCopy(name, url.href, r.clone());
      return r.json();
    });
  }
  function parse(bytes) { return JSON.parse(new TextDecoder().decode(bytes)); }
  // The old copy with the server's instructions applied (feedPatch()), as
  // bytes throughout: making strings of it costs a phone a tenth of a second.
  function rebuild(old, lines) {
    var starts = [2], parts = [], size = 0, comma = new Uint8Array([44, 10]), encoder = new TextEncoder();
    for (var nl = old.indexOf(10, 2); nl > 0; nl = old.indexOf(10, nl + 1)) starts.push(nl + 1);
    var last = starts.length - 2;
    function add(part) { parts.push(part); size += part.length; }
    add(encoder.encode('[\n'));
    for (var i = 1; i < lines.length; i++) {
      if (i > 1) add(comma);
      if (lines[i].charAt(0) === '{') { add(encoder.encode(lines[i])); continue; }
      var at = lines[i].split(','), from = +at[0], to = from + +at[1] - 1;
      if (!(to <= last)) return null;
      add(old.subarray(starts[from], starts[to + 1] - (to === last ? 1 : 2)));
    }
    add(encoder.encode('\n]'));
    var out = new Uint8Array(size), pos = 0;
    parts.forEach(function (part) { out.set(part, pos); pos += part.length; });
    return out;
  }
  function loadChanges(key, name, kept, tag) {
    function store(body, etag) {
      // Written once the page has had its data; a tab closed before that
      // keeps the older copy, and asks from there next time.
      setTimeout(function () { keepCopy(name, key, new Response(body, { headers: { ETag: etag } })); }, 0);
    }
    // Not the copy the server thinks it is: ask for everything instead.
    function wrong() { markCopy(name, ''); return null; }
    var asked = fetch(key + '&since=' + encodeURIComponent(tag), { credentials: 'same-origin', cache: 'no-store' }).then(function (r) {
      if (!r.ok) throw new Error('Could not load data (' + r.status + ')');
      return r.text().then(function (text) { return { text: text, etag: r.headers.get('ETag') }; });
    });
    return Promise.all([kept, asked]).then(function (got) {
      var copy = got[0], answer = got[1];
      if (answer.text.charAt(0) !== '{') {         // the whole feed after all
        if (answer.etag) store(answer.text, answer.etag);
        return JSON.parse(answer.text);
      }
      if (!copy) return wrong();
      // Another tab has just kept a newer one.
      if (copy.etag !== tag) return loadChanges(key, name, kept, copy.etag);
      var lines = answer.text.split('\n'), head = JSON.parse(lines[0]);
      if (head.same) return parse(copy.bytes);
      var bytes = rebuild(copy.bytes, lines);
      if (!bytes) return wrong();
      return crypto.subtle.digest('SHA-256', bytes).then(function (sum) {
        var hex = Array.prototype.map.call(new Uint8Array(sum, 0, 8), function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
        if (hex !== head.hash) return wrong();
        store(bytes, head.etag);
        return parse(bytes);
      });
    });
  }
  // What the head already asked for, once; else a load of its own.
  function taken(url) {
    var had = early && early.key === url.href ? early.load : null;
    if (had) early = null;
    return had || load(url);
  }
  // The Script Builder's: the copy from the last visit (null without one) to
  // draw from at once, and the feed as it is now. Objects of its own, because
  // it writes on them.
  function feed(path) {
    var got = taken(new URL(path, document.baseURI));
    return { fast: got.kept.then(function (c) { return c ? parse(c.bytes) : null; }).catch(function () { return null; }), fresh: got.fresh };
  }
  function asset(path) {
    var key = String(path).replace(/^\/?assets\//, '');
    return '/assets/' + ((window.BOTC_ASSETS || {})[key] || key);
  }
  function script(path) {
    var url = asset(path);
    if (scripts.has(url)) return scripts.get(url);
    var request = new Promise(function (resolve, reject) {
      var node = document.createElement('script');
      node.src = url;
      node.onload = resolve;
      node.onerror = function () { node.remove(); scripts.delete(url); reject(new Error('Could not load ' + path)); };
      document.head.appendChild(node);
    });
    scripts.set(url, request);
    return request;
  }
  // The prefix that turns a site page name into a link from THIS page: '' at
  // the root, '../' or '../../' on a server-rendered one. An SSR page states
  // it outright as window.LINK_ROOT; everywhere else it is read back off our
  // own stylesheet link.
  //
  // "Our own" is the load-bearing word. This used to take the FIRST
  // link[rel=stylesheet] in the document, which is only ours in a clean
  // browser: an ad blocker injects its element-hiding stylesheet at
  // document_start, so for those readers the first stylesheet was the
  // extension's, and every nav link built from the root (Tools, Create a
  // Character, My Account, Messages, search results) pointed into
  // chrome-extension://... — clicking "My Account" opened the blocker's own
  // filter list instead of the wiki. So a candidate has to look like a path
  // on this site: something before 'assets/' that is only './' and '../'
  // steps, never a scheme or a host, whatever it happens to keep under an
  // assets/ folder of its own.
  function root() {
    if (window.LINK_ROOT != null) return window.LINK_ROOT;
    var links = document.querySelectorAll('link[rel~="stylesheet"]');
    for (var i = 0; i < links.length; i++) {
      var href = links[i].getAttribute('href') || '';
      var cut = href.indexOf('assets/');
      if (cut < 0) continue;
      var prefix = href.slice(0, cut);
      if (!/^(?:\.{0,2}\/)*$/.test(prefix)) continue;
      return prefix;
    }
    return '';
  }
  function style(path) {
    var url = asset(path);
    if (document.querySelector('link[href="' + url + '"]')) return;
    var node = document.createElement('link');
    node.rel = 'stylesheet'; node.href = url; document.head.appendChild(node);
  }

  /* /api/boot: the site-text overrides and the announcement, one request per
     page. site.js starts it; me() below waits on it when there is no login
     hint, because the Worker sets the hint on that response for a session
     that predates it. Shared, so the page never asks twice. */
  var bootPromise = null;
  function boot() {
    if (!bootPromise) {
      bootPromise = fetch('/api/boot', { credentials: 'same-origin', cache: 'no-cache' })
        .then(function (r) { return r.json(); })
        .catch(function () { return null; });
    }
    return bootPromise;
  }

  /* Who is reading — ONE answer per page. site.js (the account link),
     favorites.js, page-viewer.js and the live text editor all ask it, and
     before this the character and collection pages asked /api/me twice.

     The session cookie is HttpOnly, so the page cannot see whether there is
     one. The Worker therefore sets a second, JS-readable cookie beside it,
     `botc_li=1`, carrying nothing but "a session cookie was issued here"
     (withLoginHint in worker.js): on every login, cleared on logout and
     whenever /api/me finds the session gone. No hint, no /api/me request —
     the logged-out reader, which is most readers, costs nothing. A session
     from before the hint existed is caught by the Worker too: it adds the
     hint to any private response for a request that carries a session and no
     hint, /api/boot included, so the no-hint path waits for boot and looks
     again before deciding.

     The 60-second sessionStorage copy (botc_me) is unchanged: it keeps the
     unread-mail count fresh enough without a request on every page. */
  var ME_KEY = 'botc_me';
  var mePromise = null;
  function loginHint() {
    try { return /(?:^|;\s*)botc_li=1(?:;|$)/.test(document.cookie || ''); } catch (e) { return false; }
  }
  function clearLoginHint() {
    try { document.cookie = 'botc_li=; Path=/; Max-Age=0; SameSite=Lax' + (location.protocol === 'https:' ? '; Secure' : ''); } catch (e) {}
  }
  function cachedMe() {
    try {
      var raw = JSON.parse(sessionStorage.getItem(ME_KEY));
      if (raw && raw.me && (Date.now() - raw.ts) < 60 * 1000) return raw.me;
    } catch (e) {}
    return null;
  }
  function fetchMe() {
    return fetch('/api/me', { credentials: 'same-origin' })
      .then(function (r) {
        // An error page says nothing about who is reading: read as "logged
        // out" it cleared the login hint and swapped an editor's account.
        if (r.ok === false) throw new Error('/api/me answered ' + r.status);
        return r.json();
      })
      .then(function (m) {
        try { sessionStorage.setItem(ME_KEY, JSON.stringify({ ts: Date.now(), me: m })); } catch (e) {}
        if (!(m && m.loggedIn)) clearLoginHint();
        syncTheme(m);
        return m;
      });
  }
  var LOGGED_OUT = { loggedIn: false, isAdmin: false };
  function withHint() {
    var c = cachedMe();
    if (c && c.loggedIn) return Promise.resolve(c);
    return fetchMe();
  }
  // Resolves to the /api/me object ({loggedIn:false,…} when logged out) and
  // rejects only when /api/me itself fails, as the old per-file copies did.
  function me(opts) {
    if (opts && opts.fresh) forgetMe();
    if (mePromise) return mePromise;
    if (loginHint()) mePromise = withHint();
    else {
      mePromise = boot().then(function () {
        return loginHint() ? withHint() : LOGGED_OUT;
      });
    }
    // A failure is not an answer to keep: the next me() asks again.
    var asked = mePromise;
    asked.catch(function () { if (mePromise === asked) mePromise = null; });
    return asked;
  }
  /* Something only the browser sees, counted towards a badge (worker/badges.js).
     Signed-in readers only; once it is earned this browser stops reporting. */
  function badgeEvent(id) {
    me().then(function (m) {
      if (!(m && m.loggedIn)) return;
      var key = 'botc_badge:' + id + ':' + (m.username || '');
      try { if (localStorage.getItem(key)) return; } catch (e) {}
      return fetch('/api/badge-event', {
        method: 'POST', credentials: 'same-origin', keepalive: true,
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ badge: id })
      }).then(function (r) { return r.json(); }).then(function (d) {
        if (d && d.done) try { localStorage.setItem(key, '1'); } catch (e) {}
      });
    }).catch(function () {});
  }
  // Forget the answer (the logout button, a page restored from the
  // back/forward cache). The next me() asks again.
  function forgetMe() {
    mePromise = null;
    try { sessionStorage.removeItem(ME_KEY); } catch (e) {}
  }

  /* The announcement bar, painted from the last copy this browser saw BEFORE
     the first paint, so the page does not jump down when /api/boot answers
     (site.js reconciles it with the fresh copy and owns the close button and
     the link formatting). requestAnimationFrame runs just before the frame is
     painted, so a bar inserted there is in the first frame that shows any of
     the body. pageShell() in worker.js inlines the same few lines right after
     <body> for the server-rendered pages, where this file is deferred —
     change the markup in one, change it in both (and show() in site.js). */
  var ANN_KEY = 'botc_announce';
  var ANN_MAX_AGE = 3 * 24 * 60 * 60 * 1000;
  function earlyAnnouncement() {
    var ann = null;
    try {
      var c = JSON.parse(localStorage.getItem(ANN_KEY));
      if (c && c.ann && c.ann.text && (Date.now() - c.ts) < ANN_MAX_AGE &&
          localStorage.getItem('botc_announce_dismissed') !== c.ann.text) ann = c.ann;
    } catch (e) {}
    if (!ann) return;
    function paint() {
      if (!document.body) { requestAnimationFrame(paint); return; }
      if (document.querySelector('.site-announcement')) return;
      var bar = document.createElement('div');
      bar.className = 'site-announcement';
      bar.setAttribute('data-early', '1');
      bar.setAttribute('data-text', ann.text);
      var span = document.createElement('span');
      // A [label](url) shows its label, which is what the formatted link
      // will read, so formatting it later moves nothing.
      span.textContent = ann.text.replace(/\[([^\]\n]+)\]\([^)\s]+\)/g, '$1');
      var btn = document.createElement('button');
      btn.className = 'site-announcement-close';
      btn.type = 'button';
      btn.setAttribute('aria-label', 'Dismiss announcement');
      btn.textContent = '×';
      bar.appendChild(span); bar.appendChild(btn);
      document.body.insertBefore(bar, document.body.firstChild);
    }
    if (document.body) paint();
    else if (window.requestAnimationFrame) requestAnimationFrame(paint);
  }
  earlyAnnouncement();

  /* A textarea that grows with its text is measured by collapsing it for a
     moment. That shortens the page, and Firefox and Safari pull the scroll
     position up to fit, so every keystroke in a long box jumped the page.
     The parent holds its height while the box is measured and the scroll is
     put back. size() returns the new height in px from ta.scrollHeight.
     Every grow-with-text box on the site goes through this. */
  function fitHeight(ta, size) {
    var x = window.scrollX, y = window.scrollY, p = ta.parentNode;
    if (p) p.style.minHeight = p.offsetHeight + 'px';
    ta.style.height = 'auto';
    ta.style.height = size() + 'px';
    if (p) p.style.minHeight = '';
    if (window.scrollY !== y) window.scrollTo(x, y);
  }

  /* The official characters as card rows (OfficialRoles.cards()), for the
     pages that list them beside the homebrew ones: All Characters, team,
     tag and tag counts, search, /favorites. One load per page; a failure
     answers [] and is forgotten, so the next call tries again. Called as
     window.BotcData.script() so the build hashes the two files. */
  var officialsP = null;
  function officials() {
    if (!officialsP) {
      officialsP = Promise.all([json(asset('roles.json')),
        window.BotcData.script('official-roles.js'), window.BotcData.script('official-tags.js')])
        .then(function (r) { return window.OfficialRoles.cards(window.OfficialRoles.buildOfficialRoles(r[0]), window.OFFICIAL_TAGS); })
        .catch(function () { officialsP = null; return []; });
    }
    return officialsP;
  }

  /* Dark mode. It is an account setting: one switch on the account page,
     saved by /api/account/dark and handed back by /api/me. A page cannot wait
     for that answer before its first paint, so the choice is mirrored in this
     browser (localStorage botc_theme, 'dark' or nothing) and put on
     <html data-theme> by the one-line script in every page's head; fetchMe()
     below keeps the mirror in step with the account, which is how the choice
     reaches a second device. Signed out there is no dark mode at all (the
     botc_li hint is part of the test), since the only switch is behind the
     login. A page whose author gave it colours of its own (data-own-colours,
     see themeAttrs in render-page.js) is never darkened: the night palette
     is built for the wiki's parchment, not for a page somebody else
     designed. */
  var THEME_KEY = 'botc_theme';
  function themeStored() {
    try { return localStorage.getItem(THEME_KEY) === 'dark'; } catch (e) { return false; }
  }
  function themeChoice() { return themeStored() && loginHint() ? 'dark' : 'light'; }
  function applyTheme() {
    var el = document.documentElement;
    if (!el || !el.setAttribute) return false;
    var dark = themeChoice() === 'dark' && !el.hasAttribute('data-own-colours');
    if (dark) el.setAttribute('data-theme', 'dark'); else el.removeAttribute('data-theme');
    try { document.dispatchEvent(new CustomEvent('botc-theme', { detail: { dark: dark } })); } catch (e) {}
    return dark;
  }
  // The browser's mirror only. The account page calls this after it has saved
  // the choice to the account.
  function setTheme(choice) {
    try {
      if (choice === 'dark') localStorage.setItem(THEME_KEY, 'dark'); else localStorage.removeItem(THEME_KEY);
    } catch (e) {}
    return applyTheme();
  }
  // What /api/me said the account wants. An answer with no `dark` in it (an
  // older copy in sessionStorage) changes nothing.
  function syncTheme(m) {
    if (!m || !m.loggedIn) { applyTheme(); return; }
    if (typeof m.dark !== 'boolean') return;
    if (m.dark !== themeStored()) setTheme(m.dark ? 'dark' : 'light');
  }
  // A page that learns its colours late (the creator page reads its theme
  // from the API) says so here.
  function ownColours(own) {
    var el = document.documentElement;
    if (!el || !el.setAttribute) return false;
    if (own) el.setAttribute('data-own-colours', ''); else el.removeAttribute('data-own-colours');
    return applyTheme();
  }
  // Another tab changed it, or this page came back from the back/forward cache.
  if (window.addEventListener) {
    window.addEventListener('storage', function (e) { if (e.key === THEME_KEY) applyTheme(); });
    window.addEventListener('pageshow', function (e) { if (e.persisted) applyTheme(); });
  }

  /* ---- work in one browser space moved into another ----
     The tools keep their work under keys of their own per account. What a
     guest made is moved to the account that signs in, and what was made
     while /api/me could not be reached (':offline:') to whoever it was.
     `from` and `to` name a key in each space. Nothing is dropped: where both
     sides hold something the two are joined, or the incoming one is kept
     beside it. Each part is removed from the old space only once it is
     written in the new one, so a full storage leaves it where it was. */
  function readKey(k, fallback) {
    try {
      var v = JSON.parse(localStorage.getItem(k));
      return v && Array.isArray(v) === Array.isArray(fallback) && typeof v === 'object' ? v : fallback;
    } catch (e) { return fallback; }
  }
  function writeKey(k, v) { localStorage.setItem(k, JSON.stringify(v)); }
  function moveKey(from, to) {
    var v = localStorage.getItem(from);
    if (v === null) return;
    try { localStorage.setItem(to, v); }
    catch (e) {
      // No room for two copies of it at once.
      localStorage.removeItem(from);
      try { localStorage.setItem(to, v); } catch (e2) { localStorage.setItem(from, v); throw e2; }
      return;
    }
    localStorage.removeItem(from);
  }
  function adoptKey(from, to) {
    if (localStorage.getItem(from) !== null && localStorage.getItem(to) === null) moveKey(from, to);
  }
  // A script as text, without the link to its My Scripts entry.
  function scriptText(chars, meta) {
    var m = {};
    Object.keys(meta || {}).sort().forEach(function (k) { if (k !== 'libId') m[k] = meta[k]; });
    return JSON.stringify([chars || [], m]);
  }
  // The author is filled in by the page, so on its own it is not a script.
  function scriptEmpty(chars, meta) {
    return !chars.length && !Object.keys(meta).some(function (k) {
      var v = meta[k];
      return k !== 'libId' && k !== 'author' && v && (typeof v !== 'object' || Object.keys(v).length);
    });
  }
  function mergeScripts(from, to) {
    var chars = readKey(from('botc_script'), []), meta = readKey(from('botc_script_meta'), {});
    var theirs = readKey(from('botc_script_library'), []).filter(function (e) { return e && e.id; });
    var hasOpen = !scriptEmpty(chars, meta);
    if (!hasOpen && !theirs.length) {
      ['botc_script', 'botc_script_meta', 'botc_script_library', 'botc_script_library_gone']
        .forEach(function (k) { localStorage.removeItem(from(k)); });
      return;
    }
    function newId() { return 's' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }
    var myChars = readKey(to('botc_script'), []), myMeta = readKey(to('botc_script_meta'), {});
    var takeOpen = hasOpen && scriptEmpty(myChars, myMeta);
    var libId = meta.libId || '';
    if (hasOpen && !takeOpen && scriptText(chars, meta) !== scriptText(myChars, myMeta)) {
      // The account has a script open already: this one becomes an entry in
      // My Scripts, or brings the entry it was opened from up to date.
      var entry = theirs.filter(function (e) { return e.id === libId; })[0];
      if (!entry) theirs.unshift(entry = { id: libId = newId(), updated: 0 });
      if (scriptText(entry.chars, entry.meta) !== scriptText(chars, meta)) {
        entry.chars = chars; entry.meta = meta; entry.updated = Date.now();
      }
    }
    var lib = readKey(to('botc_script_library'), []), byId = {}, add = [];
    lib.forEach(function (e) { if (e && e.id) byId[e.id] = e; });
    theirs.forEach(function (e) {
      var same = byId[e.id];
      if (same && scriptText(same.chars, same.meta) === scriptText(e.chars, e.meta)) return;
      if (same) {
        var id = newId();
        if (e.id === libId) libId = id;
        e.id = id;
      }
      // Never the account's yet, whatever the old space said.
      delete e.saved; delete e.syncedUpdated;
      e.meta = e.meta || {};
      e.meta.libId = e.id;
      add.push(e);
    });
    if (add.length) writeKey(to('botc_script_library'), add.concat(lib));
    localStorage.removeItem(from('botc_script_library'));
    localStorage.removeItem(from('botc_script_library_gone'));
    if (takeOpen) {
      if (libId) meta.libId = libId;
      writeKey(to('botc_script_meta'), meta);
      writeKey(to('botc_script'), chars);
    }
    localStorage.removeItem(from('botc_script'));
    localStorage.removeItem(from('botc_script_meta'));
  }
  var TOKEN_LOOKS = ['botc_token_style_v1', 'botc_token_adj_v1', 'botc_token_assets_v1'];
  function mergeTokens(from, to) {
    function join(k, idOf) {
      if (localStorage.getItem(from(k)) === null) return;
      if (localStorage.getItem(to(k)) !== null) {
        var mine = readKey(to(k), []), have = {};
        mine.forEach(function (x) { have[idOf(x)] = 1; });
        var more = readKey(from(k), []).filter(function (x) { return !have[idOf(x)]; });
        if (more.length) writeKey(to(k), mine.concat(more));
        localStorage.removeItem(from(k));
      } else moveKey(from(k), to(k));
    }
    // The characters first: a set naming one that is not there yet loses it.
    join('botc_token_ext_v1', function (c) { return c && c.slug; });
    join('botc_token_set', String);
    var OVR = 'botc_token_ovr_v1', ovr = readKey(from(OVR), {});   // rewordings, by character
    if (Object.keys(ovr).length) writeKey(to(OVR), Object.assign(ovr, readKey(to(OVR), {})));
    localStorage.removeItem(from(OVR));
    TOKEN_LOOKS.forEach(function (k) { adoptKey(from(k), to(k)); });
  }
  // Fancy Scripts: one design being worked on, and a short list of others.
  function mergeFancy(from, to) {
    var OPEN = 'botc_fancy_v2', RECENT = 'botc_fancy_recent';
    adoptKey(from(OPEN), to(OPEN));
    var left = localStorage.getItem(from(OPEN));
    if (left === null && localStorage.getItem(from(RECENT)) === null) return;
    var list = readKey(to(RECENT), []), have = {};
    list.forEach(function (d) { if (d) have[d.key] = 1; });
    var more = readKey(from(RECENT), []).filter(function (d) { return d && !have[d.key]; });
    if (left !== null && left !== localStorage.getItem(to(OPEN))) {
      var design = readKey(from(OPEN), {});
      if (design.key && design.script) {
        more = more.filter(function (d) { return d.key !== design.key; });
        more.unshift({ key: design.key, name: design.sourceLabel || 'Untitled', at: Date.now(), design: design });
      }
    }
    if (more.length) writeKey(to(RECENT), more.concat(list));
    localStorage.removeItem(from(OPEN));
    localStorage.removeItem(from(RECENT));
  }
  /* Which account a browser's ':offline:' work belongs to: the last one this
     browser saw, unless somebody has logged in or out since. '' is unknown,
     and goes to whoever is found next. */
  var OFFLINE_KEY = 'botc_offline_spaces', LAST_KEY = 'botc_tool_last';
  function sessionMark() { return localStorage.getItem('botc_tool_session') || ''; }
  function rememberOwner(owner) {
    var last = readKey(LAST_KEY, {});
    if (last.owner !== owner || last.mark !== sessionMark()) writeKey(LAST_KEY, { owner: owner, mark: sessionMark() });
  }
  function noteOffline(tab) {
    var spaces = readKey(OFFLINE_KEY, {}), last = readKey(LAST_KEY, {});
    if (spaces[tab] != null) return;
    spaces[tab] = last.owner && last.mark === sessionMark() ? last.owner : '';
    writeKey(OFFLINE_KEY, spaces);
  }
  /* The designs run to megabytes and only the editors open them, so a reading
     page leaves them (and the note of an offline space) for the next editor. */
  function gatherWork(owner, editor, blocked, key) {
    function bring(from) {
      mergeScripts(from, key);
      mergeTokens(from, key);
      if (editor) mergeFancy(from, key);
    }
    var spaces = readKey(OFFLINE_KEY, {});
    Object.keys(spaces).forEach(function (tab) {
      if (spaces[tab] && spaces[tab] !== owner) return;
      try {
        bring(function (k) { return k + ':offline:' + tab; });
        if (!editor) return;
        // What the account already has its own of (a token style) stays out.
        TOKEN_LOOKS.forEach(function (k) { localStorage.removeItem(k + ':offline:' + tab); });
        delete spaces[tab];
        if (Object.keys(spaces).length) writeKey(OFFLINE_KEY, spaces); else localStorage.removeItem(OFFLINE_KEY);
      } catch (e) { /* storage is full: it stays where it is */ }
    });
    if (!owner) return;
    rememberOwner(owner);
    // Never another signed-in account's: a key an older release may have
    // left for one reads as empty here.
    bring(function (k) { return blocked[k] ? k + ':none' : k; });
  }

  // A tool tab keeps the identity it opened with. The server checks the
  // same ID on writes, even when a different tab has replaced the cookie.
  var tools;
  function toolSession() {
    if (tools) return tools;
    var editor = /\/(script|publish-script|fancyscripts|tokens)(\.html)?\/?$/.test(location.pathname);
    function identity(m) { return m && m.loggedIn && m.userId ? String(m.userId) : ''; }
    tools = me({ fresh: editor }).then(function (m) {
      if (m.loggedIn && !m.userId) return fetchMe();
      return m;
    }).then(function (m) {
      var owner = identity(m);
      if (m.loggedIn && !owner) throw new Error('No account in the answer');
      // Old releases used one set of keys. Move an account's copy out
      // of the guest space before any tool can read it.
      var blocked = {};
      function migrate(marker, keys, fancy) {
        try {
          var stamp = JSON.parse(localStorage.getItem(marker) || 'null');
          if (fancy) stamp = stamp && stamp.owner;
          if (!stamp) return;
          var id = String(stamp).replace(/^id:/, '');
          if (!/^id:\d+$/.test(stamp)) {
            if (!owner || stamp !== String(m.username).toLowerCase()) {
              keys.forEach(function (k) { blocked[k] = true; });
              return;
            }
            id = owner;
          }
          keys.forEach(function (k) {
            var value = localStorage.getItem(k);
            if (value === null) return;
            var dest = k + ':id:' + id;
            if (localStorage.getItem(dest) === null) localStorage.setItem(dest, value);
            localStorage.removeItem(k);
          });
          localStorage.removeItem(marker);
        } catch (e) { keys.forEach(function (k) { blocked[k] = true; }); }
      }
      migrate('botc_script_library_owner', ['botc_script', 'botc_script_meta', 'botc_script_library', 'botc_script_library_gone']);
      migrate('botc_fancy_cloud', ['botc_fancy_v2', 'botc_fancy_cloud'], true);

      function key(k) { return owner ? k + ':id:' + owner : blocked[k] ? k + ':guest' : k; }
      try { gatherWork(owner, editor, blocked, key); } catch (e) { /* storage is off or full: what is there stays */ }
      window.addEventListener('storage', function (e) {
        if (e.key !== 'botc_tool_session') return;
        forgetMe();
        if (editor) location.reload();
      });
      if (editor) {
        function verify() {
          me({ fresh: true }).then(function (now) {
            if (identity(now) !== owner) location.reload();
          }).catch(function () { /* still offline */ });
        }
        window.addEventListener('pageshow', function (e) { if (e.persisted) verify(); });
        document.addEventListener('visibilitychange', function () { if (!document.hidden) verify(); });
      }
      return { owner: owner, username: owner ? m.username : '', key: key };
    }).catch(function () {
      // An offline page must not guess the identity behind an expired cookie.
      var tab = Math.random().toString(36).slice(2);
      try {
        tab = sessionStorage.getItem('botc_offline_tab') || tab;
        sessionStorage.setItem('botc_offline_tab', tab);
        noteOffline(tab);
      } catch (e) {}
      return { owner: '', username: '', offline: true, key: function (k) { return k + ':offline:' + tab; } };
    });
    return tools;
  }

  /* Page state kept for Back and a reload: a filter box registers what it
     wants kept (keep(key, get)), gets back what was kept last time, and it
     goes into the history entry as the page is left. With {store: name} it
     is also kept in localStorage, so the page opens on it next visit too;
     the history entry still wins on Back, since it is that exact visit.
     Merged into history.state, so site.js's scroll and anything else kept
     there survive. */
  var KEEP = 'botcKeep', keepers = Object.create(null);
  function keepNow() {
    var mine = {}, any = false;
    Object.keys(keepers).forEach(function (k) {
      var v = null;
      try { v = keepers[k].get(); } catch (e) { return; }
      if (v == null) return;
      mine[k] = v; any = true;
      var store = keepers[k].store;
      if (store) {
        var s = keepers[k].stored ? keepers[k].stored(v) : v;
        try { if (s == null) localStorage.removeItem(store); else localStorage.setItem(store, JSON.stringify(s)); } catch (e) {}
      }
    });
    if (!any) return;
    try {
      var st = {}, cur = history.state;
      if (cur && typeof cur === 'object') for (var k in cur) st[k] = cur[k];
      st[KEEP] = mine;
      history.replaceState(st, '');
    } catch (e) { /* file:// or sandboxed */ }
  }
  function keep(key, get, opts) {
    opts = opts || {};
    // Mounted again on this page (a list redrawn): carry on from where the
    // last one was, not from what the history entry held when it opened.
    var prev = keepers[key];
    keepers[key] = { get: get, store: opts.store, stored: opts.stored };
    if (prev) { try { return prev.get() || null; } catch (e) { return null; } }
    var saved = null;
    try { saved = history.state && history.state[KEEP] && history.state[KEEP][key] || null; } catch (e) {}
    if (!saved && opts.store) {
      try { saved = JSON.parse(localStorage.getItem(opts.store)); } catch (e) {}
    }
    return saved || null;
  }
  if (window.addEventListener && document.addEventListener) {
    window.addEventListener('pagehide', keepNow);
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'hidden') keepNow();
    });
  }
  /* Scroll straight to y. The site sets scroll-behavior: smooth on <html>,
     and a plain scrollTo() after Back then glides the whole way down from
     the top, which reads as the page jumping about. */
  function jumpTo(y) {
    var el = document.documentElement, was = el.style.scrollBehavior;
    el.style.scrollBehavior = 'auto';
    window.scrollTo(0, y || 0);
    el.style.scrollBehavior = was;
  }

  // The pages with the feed's preload script need the grid at once. With a copy
  // kept that script leaves it to this: ask for the changes now, not when the
  // page's own scripts have run.
  if (copyTag('botc_feed:grid') && document.querySelector('script[data-feed-preload]')) {
    var gridUrl = new URL('characters.json?fields=grid', document.baseURI);
    if (keptName(gridUrl)) { early = { key: gridUrl.href, load: load(gridUrl) }; early.load.fresh.catch(function () {}); }
  }

  window.BotcData = {
    toolSession: toolSession,
    json: json, feed: feed, asset: asset, script: script, style: style, root: root, officials: officials,
    boot: boot, me: me, forgetMe: forgetMe, loginHint: loginHint, badgeEvent: badgeEvent,
    fitHeight: fitHeight, keep: keep, keepNow: keepNow, jumpTo: jumpTo,
    theme: { choice: themeChoice, set: setTheme, apply: applyTheme, ownColours: ownColours }
  };
})();
