/* ── System text overrides (the /text-editor page) ─────────────────────────
   Wording the owner has rewritten on /text-editor, applied to this page as it
   renders. The catalogue of editable strings is built in the browser by
   text-scan.js; only the strings that were actually CHANGED are stored, and
   only those come down here, so this whole block does nothing on a site with
   no edits.

   It rewrites text nodes and the handful of reader-visible attributes —
   never markup, never innerHTML — so an override can change words and
   nothing else. A MutationObserver re-runs it on anything rendered later,
   which is what covers the client-rendered pages (browse lists, comments,
   editor previews) and content that loads after the first paint.

   Two things decide what is safe to touch:
     - scope. An override made from a string found on exactly one page only
       applies on that page; one from a shared assets/*.js file (or found on
       several pages, like the topbar and footer) applies site-wide.
     - opt-out. Anything inside [data-no-text-override] or a contenteditable
       is left alone, and so is everything PEOPLE wrote (USER_CONTENT below):
       "Each night" is a sort label in sao.js and also the opening of half the
       abilities on the wiki, and an override of the first must never reach
       the second.
     - word edges. A match has to start and end on a word boundary, so an
       override of "Go" cannot land inside "Good".

   The map is kept in localStorage so a repeat visit applies it immediately
   instead of flashing the original wording, but it is re-fetched on every
   page load all the same — the stored copy buys the first paint, never a
   skipped request, or an edit would outlive several reloads. This runs first
   in the file on purpose: the sooner it goes, the less there is to see. */
(function () {
  var KEY = 'botc_site_text';
  var ATTRS = ['placeholder', 'title', 'alt', 'aria-label'];
  var ATTR_SEL = '[placeholder],[title],[alt],[aria-label]';
  var SKIP_TAGS = { SCRIPT: 1, STYLE: 1, NOSCRIPT: 1, TEXTAREA: 1, TEMPLATE: 1 };
  var OBS = { childList: true, subtree: true, characterData: true };
  var rules = [];
  var allItems = [];      // the map as it stands
  var minLen = 0;
  var observer = null;

  function here() {
    var p = location.pathname.replace(/\.html$/, '');
    if (p.length > 1) p = p.replace(/\/+$/, '');
    return (p === '' || p === '/index') ? '/' : p;
  }
  function inScope(scope) {
    if (!scope || scope === '*') return true;
    var want = scope.replace(/\.html$/, '');
    if (want.length > 1) want = want.replace(/\/+$/, '');
    if (want === '' || want === '/index') want = '/';
    return here() === want;
  }

  function escRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

  /* A {placeholder} in the original marks a slot the site fills in (the list
     of missing bits in the Partial banner, say). Those become a capture group
     so the filled-in value survives into the replacement. */
  function compile(item) {
    if (/\{[A-Za-z][\w-]*\}/.test(item.o)) {
      var names = [];
      var pattern = escRe(item.o).replace(/\\\{([A-Za-z][\w-]*)\\\}/g, function (m, n) {
        names.push(n);
        return '([\\s\\S]{0,300}?)';
      });
      return { re: new RegExp(pattern, 'g'), names: names, from: item.o, to: item.r };
    }
    return { from: item.o, to: item.r };
  }

  function filler(rule) {
    return function () {
      var args = arguments;
      return rule.to.replace(/\{([A-Za-z][\w-]*)\}/g, function (m, n) {
        var i = rule.names.indexOf(n);
        return i >= 0 ? (args[i + 1] == null ? '' : args[i + 1]) : m;
      });
    };
  }

  function rewrite(text) {
    if (!text || text.length < minLen) return text;
    return pass(text, rules);
  }

  /* Every occurrence of `from` that sits on word edges. The same test the
     live editor's guard makes (bounded() in text-live.js): an edge that is a
     letter or digit must not be glued to another one. */
  var WORDCH = /[A-Za-z0-9]/;
  function replaceBounded(text, from, to) {
    var out = '', at = 0, i;
    var headWord = WORDCH.test(from.charAt(0));
    var tailWord = WORDCH.test(from.charAt(from.length - 1));
    while ((i = text.indexOf(from, at)) >= 0) {
      var ok = !(headWord && i > 0 && WORDCH.test(text.charAt(i - 1))) &&
        !(tailWord && WORDCH.test(text.charAt(i + from.length)));
      if (ok) { out += text.slice(at, i) + to; at = i + from.length; }
      else { out += text.slice(at, i + 1); at = i + 1; }
    }
    return out + text.slice(at);
  }

  function pass(text, list) {
    var out = text;
    for (var i = 0; i < list.length; i++) {
      var rule = list[i];
      if (rule.re) {
        rule.re.lastIndex = 0;
        if (!rule.re.test(out)) continue;
        rule.re.lastIndex = 0;
        out = out.replace(rule.re, filler(rule));
      } else if (out.indexOf(rule.from) >= 0) {
        out = replaceBounded(out, rule.from, rule.to);
      }
    }
    return out;
  }

  /* What a rule needs to find before it can change anything: its original
     text, or for a {placeholder} rule the longest literal run between the
     slots. A subtree whose textContent holds none of them cannot contain a
     text node any rule would touch (textContent IS its text nodes laid end
     to end), so it is skipped without walking it. That check is what keeps
     the observer near-free on pages that draw thousands of cards: before
     it, every card appended by a filter re-sort was walked node by node. */
  // Pure: compiled rules in, {list, any} out. `any` is a rule made of
  // nothing but placeholders, which could match anything.
  function needlesFor(list) {
    var out = { list: [], any: false };
    for (var i = 0; i < list.length; i++) {
      var r = list[i], best = '';
      if (r.re) {
        var parts = r.from.split(/\{[A-Za-z][\w-]*\}/);
        for (var j = 0; j < parts.length; j++) if (parts[j].length > best.length) best = parts[j];
      } else best = r.from;
      if (!best) { out.any = true; continue; }
      if (out.list.indexOf(best) < 0) out.list.push(best);
    }
    return out;
  }
  function textMayMatch(n, text) {
    if (n.any) return true;
    if (!text) return false;
    for (var i = 0; i < n.list.length; i++) if (text.indexOf(n.list[i]) >= 0) return true;
    return false;
  }
  var needles = needlesFor([]);
  function rebuildNeedles() { needles = needlesFor(rules); }
  function mayMatch(text) { return textMayMatch(needles, text); }

  /* What every rewritten node SAID before we touched it. A change of rules
     (a save, an Undo, a second edit of the same words) starts again from that
     source text instead of trying to reverse the old wording by text — which
     could not undo an edit that only deleted words, and applied an edit whose
     new wording contains the old one a second time. A node the page itself
     has since changed (its text is no longer what we wrote) is taken as new
     source. `gen` moves with the rules, so the observer can skip a node it
     already did under the current set (a card moved by a re-sort).
     `touched` holds the rewritten nodes so a rules change can reach the ones
     no longer matching any rule; it only ever holds nodes we rewrote. */
  var gen = 0;
  var srcText = typeof WeakMap === 'function' ? new WeakMap() : null;
  var srcAttrs = typeof WeakMap === 'function' ? new WeakMap() : null;
  var touched = [];

  function patchAttrs(root, anyOptOut, skipSeen) {
    if (!root || !root.querySelectorAll) return;
    var list = Array.prototype.slice.call(root.querySelectorAll(ATTR_SEL));
    if (root.nodeType === 1 && root.matches && root.matches(ATTR_SEL)) list.push(root);
    for (var i = 0; i < list.length; i++) {
      var el = list[i];
      if (insideSkipped(el, anyOptOut)) continue;
      for (var a = 0; a < ATTRS.length; a++) {
        if (el.hasAttribute(ATTRS[a])) patchAttr(el, ATTRS[a], skipSeen);
      }
    }
  }

  function patchAttr(el, name, skipSeen) {
    var v = el.getAttribute(name);
    var recs = srcAttrs && srcAttrs.get(el);
    var rec = recs && recs[name];
    if (rec && rec.out === v && skipSeen && rec.gen === gen) return;
    var from = (rec && rec.out === v) ? rec.from : v;
    if (!rec && !mayMatch(from)) return;
    var out = rewrite(from);
    if (out !== v) el.setAttribute(name, out);
    if (!srcAttrs) return;
    if (out !== from) {
      if (!recs) { recs = {}; srcAttrs.set(el, recs); touched.push(el); }
      recs[name] = { from: from, out: out, gen: gen };
    } else if (recs) {
      delete recs[name];
      if (!Object.keys(recs).length) srcAttrs['delete'](el);
    }
  }

  function patchText(node, skipSeen) {
    var v = node.nodeValue;
    var rec = srcText && srcText.get(node);
    if (!v && !rec) return;
    if (rec && rec.out === v && skipSeen && rec.gen === gen) return;
    var from = (rec && rec.out === v) ? rec.from : v;
    var out = rewrite(from);
    if (out !== v) node.nodeValue = out;
    if (!srcText) return;
    if (out !== from) {
      if (!rec) touched.push(node);
      srcText.set(node, { from: from, out: out, gen: gen });
    } else if (rec) srcText['delete'](node);
  }

  /* What a text node said before any override touched it: live mode matches
     the catalogue against this, so an edited (or emptied) piece of wording is
     still recognised as the source string it came from. */
  function sourceOf(node) {
    var rec = srcText && node && srcText.get(node);
    return (rec && rec.out === node.nodeValue) ? rec.from : (node ? node.nodeValue : '');
  }

  /* Put every node we rewrote under the old rules through the new ones. */
  function redoTouched() {
    var keep = [];
    for (var i = 0; i < touched.length; i++) {
      var n = touched[i];
      if (!connected(n)) continue;
      if (n.nodeType === 3) {
        patchText(n, false);
        if (srcText.get(n)) keep.push(n);
      } else {
        var names = Object.keys(srcAttrs.get(n) || {});
        for (var j = 0; j < names.length; j++) patchAttr(n, names[j], false);
        if (srcAttrs.get(n)) keep.push(n);
      }
    }
    touched = keep;
  }

  var OPT_OUT = '[data-no-text-override],[contenteditable]';
  /* Where the words on the page are somebody's writing rather than the
     site's: a character's name, ability and almanac prose, a script's or
     collection's synopsis, a wiki page or news body, comments, messages,
     the cards and tiles that repeat any of those, a profile. Matched by the
     classes the renderers already print (render.js, render-page.js,
     render-wiki.js, render-news.js and the client-side lists) rather than by
     marking the renderers, so nothing they print had to change. The section
     headings around this prose ("Summary", "How to Run", "Synopsis") are the
     site's own and stay editable, which is why the character parchment is
     listed by its paragraphs and not as a whole. A new surface that prints
     user text gets its class added here, or carries [data-user-content]. */
  var USER_CONTENT = [
    '[data-user-content]',
    // a character page
    '.gen-title', '.char-parchment p', '.char-parchment li', '.callout', '.ex',
    '.quote', '.pronounce', '.info-credit', '.jname', '.jtext', '.rel-name', '.rel-note',
    '.custom-box-h', '.custom-box-body', '.json-body', '.tag-link', '.author-link',
    '.appears-in-link',
    // script and collection pages
    '.script-title-fallback', '.coll-title', '.sv-tagline', '.script-desc',
    '.script-meta-line', '.sv-section > p', '.sv-boot-list', '.script-char-text',
    '.sv-night-text', '.sv-credits-list', '.sv-info-author', '.sv-view-bar b',
    '.sc-name', '.sc-by', '.sc-blurb', '.sc-body h3',
    // wiki pages, articles, news
    '.wiki-title', '.wiki-subtitle', '.wiki-meta', '.wiki-body', '.wiki-infobox',
    '.rules-list', '.wiki-pagelink-title', '.wiki-pagelink-blurb', '.news-body', '.news-meta',
    '.news-article-head h1', '.news-card-title', '.news-card-summary',
    // cards, tiles and rows that repeat a page's own words
    '.char-card-name', '.char-card-ability', '.search-result-name',
    '.search-result-ability', '.collection-name', '.collection-tile-tagline',
    '.script-tile-desc', '.featured-name', '.featured-ability', '.featured-lede',
    '.featured-body', '.recent-name', '.draft-tile-name', '.fav-tile-name',
    '.creator-name', '.pin-name', '.pin-text',
    // people talking: comments, messages, modmail, profiles, suggestions
    '.cmt-body', '.cmt-who', '.bubble', '.convo-preview', '.convo-name',
    '.msg-body', '.adm-body', '.profile-bio', '.profile-hero-text h1',
    '.profile-uname', '.hist-body', '.sg-note', '.sg-note-msg', '.sg-reply-said',
    '.sg-inbox-name', '.sg-inbox-note'
  ].join(',');
  var SKIP = OPT_OUT + ',' + USER_CONTENT;
  function optedOut(node) {
    var el = node && (node.nodeType === 1 ? node : node.parentNode);
    return !!(el && el.closest && el.closest(SKIP));
  }
  // Asked against the whole document, not a subtree: the observer hands us
  // nodes from inside an opted-out container (the text editor's own list of
  // strings, which must show them as they are), and a container's marker is
  // above those nodes, not inside them. Asked ONCE per pass — it is a scan of
  // the whole document, and asking it per added node is what made a page of
  // 700 cards cost seconds.
  function anyOptOutNow() { return !!document.querySelector(OPT_OUT); }
  // Is this node inside somebody's writing (always asked — it is on nearly
  // every page) or, when the page has any, an opted-out container?
  function insideSkipped(node, anyOptOut) {
    var el = node && (node.nodeType === 1 ? node : node.parentNode);
    return !!(el && el.closest && el.closest(anyOptOut ? SKIP : USER_CONTENT));
  }

  function walk(root, anyOptOut, skipSeen) {
    if (!root) return;
    // `root` is asked with closest(), so its ANCESTORS count: the observer
    // hands us nodes from inside an opted-out container (a comment that just
    // arrived, the text editor's own list of strings), and the container's
    // marker is above those nodes, not inside them.
    if (root.nodeType !== 9 && root.nodeType !== 11 && insideSkipped(root, anyOptOut)) return;
    if (root.nodeType === 3) { patchText(root, skipSeen); return; }
    if (root.nodeType !== 1 && root.nodeType !== 9 && root.nodeType !== 11) return;
    var doc = root.ownerDocument || document;
    var all = root.nodeType === 9 ? root.documentElement : root;
    if (all && mayMatch(all.textContent)) {
      // Elements are visited too, so a skipped container (somebody's writing,
      // or an opted-out box) is rejected ONCE with its whole subtree, instead
      // of asking closest() per text node.
      var skipSel = anyOptOut ? SKIP : USER_CONTENT;
      var walker = doc.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
        acceptNode: function (n) {
          if (n.nodeType === 1) {
            return (SKIP_TAGS[n.nodeName] || n.matches(skipSel))
              ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP;
          }
          return NodeFilter.FILTER_ACCEPT;
        }
      });
      var n, list = [];
      while ((n = walker.nextNode())) list.push(n);
      for (var i = 0; i < list.length; i++) patchText(list[i], skipSeen);
    }
    patchAttrs(root, anyOptOut, skipSeen);
  }

  var titleRec = null;
  function applyAll() {
    if (!rules.length && !touched.length && !titleRec) return;
    if (observer) observer.disconnect();
    gen++;
    var anyOptOut = anyOptOutNow();
    redoTouched();
    walk(document.body || document.documentElement, anyOptOut, true);
    var cur = document.title;
    var from = (titleRec && titleRec.out === cur) ? titleRec.from : cur;
    var t = rewrite(from);
    if (t !== cur) document.title = t;
    titleRec = t !== from ? { from: from, out: t } : null;
    if (observer && document.body) { observer.takeRecords(); observer.observe(document.body, OBS); }
  }

  function connected(n) {
    return n.isConnected !== undefined ? n.isConnected : document.documentElement.contains(n);
  }

  /* The nodes a batch of records actually needs walked: still in the page,
     each once, and not inside another node of the same batch (that one's
     walk covers it). A filter re-sort hands over every card it moved; a
     parent rebuilt and then filled hands over the parent AND its children. */
  function rootsOf(touched, isConnected) {
    var set = typeof Set === 'function' ? new Set(touched) : null;
    var out = [], done = set ? new Set() : null;
    for (var i = 0; i < touched.length; i++) {
      var n = touched[i];
      if (!n || !(isConnected || connected)(n)) continue;
      if (done) { if (done.has(n)) continue; done.add(n); }
      var covered = false;
      if (set) {
        for (var p = n.parentNode; p; p = p.parentNode) { if (set.has(p)) { covered = true; break; } }
      }
      if (!covered) out.push(n);
    }
    return out;
  }

  function startObserver() {
    if (observer || !window.MutationObserver || !document.body) return;
    observer = new MutationObserver(function (records) {
      var touched = [], i, j;
      for (i = 0; i < records.length; i++) {
        if (records[i].type === 'characterData') touched.push(records[i].target);
        else for (j = 0; j < records[i].addedNodes.length; j++) touched.push(records[i].addedNodes[j]);
      }
      if (!touched.length) return;
      var roots = rootsOf(touched);
      if (!roots.length) return;
      // Our own edits must not wake the observer again: drop the records we
      // generate while patching, then start listening afresh.
      observer.disconnect();
      var anyOptOut = anyOptOutNow();
      for (i = 0; i < roots.length; i++) walk(roots[i], anyOptOut, true);
      observer.takeRecords();
      observer.observe(document.body, OBS);
    });
    observer.observe(document.body, OBS);
  }

  // An empty replacement is allowed: it is wording that was removed.
  function usable(it) {
    return it && it.o && typeof it.r === 'string' && it.o !== it.r && inScope(it.s);
  }
  var bylen = function (a, b) { return b.o.length - a.o.length; };

  function setItems(items) {
    allItems = items || [];
    // Longest first, so an override of a whole sentence wins over one of a
    // phrase inside it.
    rules = allItems.filter(usable).sort(bylen).map(compile);
    minLen = rules.length ? Math.min.apply(null, rules.map(function (r) {
      // a rule with a {placeholder} can match something shorter than itself
      return r.re ? 1 : r.from.length;
    })) : 0;
    rebuildNeedles();
  }

  function run() {
    applyAll();
    if (rules.length) startObserver();
  }

  /* One request for everything site.js needs from the server on a page load:
     the text overrides AND the announcement (the banner code below reads the
     same promise). They were two fetches, two Worker invocations and, on a
     phone, two round trips per page. /api/boot answers both.
     cache:'no-store' matters as much as the header does — without it a
     refresh right after a save can be answered from the browser's own copy. */
  var bootPromise = window.BotcData.boot();
  window.__botcBoot = bootPromise;
  var bootUsed = false;

  // The first call takes the page-load answer; a later one (the text editor
  // after a save, live mode after an edit) has to ask again, or it would
  // re-apply the map as it stood when the page loaded.
  function refresh() {
    var source = bootUsed
      ? fetch('/api/boot', { credentials: 'same-origin', cache: 'no-cache' })
        .then(function (r) { return r.json(); }).catch(function () { return null; })
      : bootPromise;
    bootUsed = true;
    return source
      .then(function (d) {
        if (!d) return null;   // unreachable: keep what is on the page
        var items = (d && d.items) || [];
        try { localStorage.setItem(KEY, JSON.stringify({ ts: Date.now(), items: items })); } catch (e) {}
        setItems(items);
        run();
        return items;
      })
      .catch(function () { return null; });
  }

  // The stored copy is for PAINT SPEED, not for saving requests: it goes on
  // immediately so a repeat visit never flashes the old wording, and then the
  // real map is fetched on every single page load. An earlier version treated
  // it as a two-minute cache and skipped the fetch, which meant an edit could
  // survive several reloads — worse than a flash by a long way.
  var cached = null;
  try { cached = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (e) {}
  if (cached && cached.items) { setItems(cached.items); run(); }
  refresh();

  // /text-editor calls refresh() after a save so the change shows at once;
  // text-live.js reads items()/inScope() to know what a piece of text on the
  // page was called in the source file before it was rewritten.
  window.SiteText = {
    refresh: refresh,
    apply: applyAll,
    items: function () { return allItems.slice(); },
    inScope: inScope,
    here: here,
    // text-live.js asks this too, so live mode never offers somebody's
    // writing even where a catalogued phrase happens to sit inside it.
    skip: optedOut,
    sourceOf: sourceOf,
    // The pure pieces, for migration/tests (not an API for pages).
    internals: { compile: compile, needlesFor: needlesFor, textMayMatch: textMayMatch, rootsOf: rootsOf }
  };
})();

/* ── Back to where you were ──────────────────────────────────────────────
   Back from a page, or a reload, loads most browse pages afresh, and their
   lists arrive after the page itself (a fetch, then cards drawn in batches).
   The browser puts the scroll back before they are there, finds the page too
   short, and leaves the reader near the top. So the position goes into the
   history entry as the page is left, and when the page comes back it is put
   back as soon as the page is tall enough to hold it. Anything the reader
   does first (a scroll, a tap, a key) wins, and it gives up after ten
   seconds. A page that keeps its own place (all-characters, /search) sets
   history.scrollRestoration to 'manual' and this leaves it alone.
   The homepage is the exception the other way: Back to it always opens at
   the top (the owner's call), so it turns the browser's own restore off too,
   and a back/forward-cache restore, which keeps the old scroll, goes to the
   top as well. */
(function () {
  // Straight there, never the smooth glide <html> is styled with.
  function jump(y) {
    if (window.BotcData && window.BotcData.jumpTo) return window.BotcData.jumpTo(y);
    window.scrollTo(0, y);
  }
  if (/^\/(index(\.html)?)?$/.test(location.pathname)) {
    try { history.scrollRestoration = 'manual'; } catch (e) {}
    window.addEventListener('pageshow', function (e) {
      if (e.persisted && !location.hash) jump(0);
    });
    return;
  }
  var KEY = 'botcY';
  function own() { try { return history.scrollRestoration === 'manual'; } catch (e) { return true; } }
  function save() {
    if (own()) return;
    try {
      var st = {}, cur = history.state;
      if (cur && typeof cur === 'object') for (var k in cur) st[k] = cur[k];
      st[KEY] = window.pageYOffset;
      history.replaceState(st, '');
    } catch (e) { /* file:// or sandboxed */ }
  }
  window.addEventListener('pagehide', save);
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'hidden') save();
  });

  var y = 0;
  try { y = history.state && +history.state[KEY] || 0; } catch (e) {}
  if (!y) return;
  var done = false, ro = null, t0 = Date.now();
  var STOP = ['wheel', 'touchstart', 'pointerdown', 'keydown'];
  function quit() {
    if (done) return;
    done = true;
    STOP.forEach(function (ev) { window.removeEventListener(ev, quit, true); });
    if (ro) ro.disconnect();
  }
  function tryIt() {
    if (done) return;
    if (own() || Date.now() - t0 > 10000) return quit();
    var room = document.documentElement.scrollHeight - window.innerHeight;
    if (room >= y - 2) { jump(y); quit(); }
  }
  STOP.forEach(function (ev) { window.addEventListener(ev, quit, { capture: true, passive: true }); });
  // Not before the page's own scripts have run: a filter box puts back the
  // filters it had (BotcData.keep) as it mounts, and scrolling to the old
  // place on the unfiltered list first would land somewhere else.
  function start() {
    if (typeof ResizeObserver === 'function' && document.body) {
      ro = new ResizeObserver(tryIt);
      ro.observe(document.body);
    }
    setTimeout(tryIt, 0);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
  window.addEventListener('load', tryIt);
})();

/* ── Live text editing (admin, opt-in) ────────────────────────────────────
   The switch on /text-editor turns on a mode where the admin browses the
   wiki normally and double-clicks any of the site's own wording to rewrite
   it in place. Everything it needs lives in assets/text-live.js, which is
   fetched only when the flag is set AND the reader really is an admin — a
   reader who sets the flag by hand gets nothing, and every save is checked
   again on the server. */
(function () {
  var FLAG = 'botc_text_edit';
  var on = false;
  try { on = localStorage.getItem(FLAG) === '1'; } catch (e) {}
  if (!on || window.TextLive) return;

  window.BotcData.me().then(function (u) {
    if (!u || !u.loggedIn || !u.isAdmin) return;
    window.BotcData.style('editor.css');
    var s = document.createElement('script');
    s.src = window.BotcData.asset('text-live.js');   // absolute: this also runs under /c/, /s/, /p/
    document.head.appendChild(s);
  }).catch(function () {});
})();

/* Shared site behaviours: search, mobile nav, script-count badge.
   Root-aware: derives the path prefix from the stylesheet href so it works
   from the site root and from subdirectories like /c/. */
(function () {
  // BotcData.root() is the single answer, and it deliberately ignores a
  // stylesheet that is not ours — see the comment on it in data.js.
  var ROOT = window.BotcData.root();

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  // Does this <a> point at the given page? Matches clean URLs ("script",
  // "../script", "/script") and the legacy .html form, but not other pages
  // that merely end with the same word (e.g. "create-script").
  function linkMatches(a, name) {
    var h = (a.getAttribute('href') || '').split(/[?#]/)[0];
    return new RegExp('(^|\\/)' + name + '(\\.html)?$').test(h);
  }
  // Without a scope, only the site's own navigation (the top bar and the
  // mobile menu) is searched: page content can hold a link that merely ends
  // the same way — a script whose slug is "script" is at s/script — and that
  // is not the Script Builder.
  function findLinks(name, scope) {
    return Array.prototype.filter.call(
      scope ? scope.querySelectorAll('a[href]') : document.querySelectorAll('.topbar a[href], .nav-dropdown a[href]'),
      function (a) { return linkMatches(a, name); }
    );
  }
  var GOOD = { townsfolk: 1, outsider: 1 };
  var TEAM_LABEL = {
    townsfolk: 'Townsfolk', outsider: 'Outsider', minion: 'Minion',
    demon: 'Demon', traveller: 'Traveller', fabled: 'Fabled', loric: 'Loric',
    other: 'Other'
  };

  /* ── Site-wide announcement banner (set on the admin dashboard) ── */
  (function () {
    var CACHE_KEY = 'botc_announce';
    var DISMISS_KEY = 'botc_announce_dismissed';
    // Announcements may contain [label](url) text links. The formatter is
    // shared with the news articles and the wiki pages (render-wiki.js, via
    // render-news.js), which escapes the text first and only lets
    // http(s)/mailto/site-relative hrefs through — so an announcement can
    // never inject markup. Neither file is on every page, so they are pulled
    // in on demand and only when the message actually contains a link.
    function loadScript(src, done) {
      var s = document.createElement('script');
      s.src = src;
      s.onload = done;
      s.onerror = done;
      document.head.appendChild(s);
    }
    function loadFormatter(cb) {
      if (window.NewsRender && window.WikiRender) return cb(window.NewsRender);
      // render-news.js forwards to render-wiki.js, so that one loads first.
      loadScript(window.BotcData.asset('render-wiki.js'), function () {
        if (window.NewsRender) return cb(window.NewsRender);
        loadScript(window.BotcData.asset('render-news.js'), function () {
          cb(window.NewsRender || null);
        });
      });
    }

    /* data.js (or, on a server-rendered page, a few inline lines right after
       <body>) has usually painted the bar already, from the copy kept below,
       so it is there in the first frame instead of pushing the page down
       when /api/boot answers. This reconciles it with the fresh answer: the
       same message keeps that bar (and only gains its close button and its
       links), a different one replaces it, none removes it. */
    function existingBar() { return document.querySelector('.site-announcement'); }
    function show(ann) {
      var old = existingBar();
      var dismissed = '';
      try { dismissed = localStorage.getItem(DISMISS_KEY) || ''; } catch (e) {}
      if (!ann || !ann.text || dismissed === ann.text) { // none, or this exact message was dismissed
        if (old) old.remove();
        return;
      }
      if (old && old.getAttribute('data-wired') === '1' && old.getAttribute('data-text') === ann.text) return;
      var bar = document.createElement('div');
      bar.className = 'site-announcement';
      bar.setAttribute('data-wired', '1');
      bar.setAttribute('data-text', ann.text);
      var span = document.createElement('span');
      span.textContent = ann.text; // plain text unless it turns out to have links
      if (/\[[^\]\n]+\]\([^)\s]+\)/.test(ann.text)) {
        loadFormatter(function (NR) {
          if (NR) span.innerHTML = NR.inlineFormat(ann.text);
        });
      }
      var btn = document.createElement('button');
      btn.className = 'site-announcement-close';
      btn.type = 'button';
      btn.setAttribute('aria-label', 'Dismiss announcement');
      btn.textContent = '×';
      btn.addEventListener('click', function () {
        try { localStorage.setItem(DISMISS_KEY, ann.text); } catch (e) {}
        bar.remove();
      });
      bar.appendChild(span);
      bar.appendChild(btn);
      // Swapped in place, so the same message costs no movement at all.
      if (old) old.parentNode.replaceChild(bar, old);
      else document.body.insertBefore(bar, document.body.firstChild);
    }
    // Dismissed on a later page, then Back to this one from memory.
    window.addEventListener('pageshow', function (e) {
      var bar = e.persisted && existingBar();
      if (!bar) return;
      try { if (localStorage.getItem(DISMISS_KEY) === bar.getAttribute('data-text')) bar.remove(); } catch (err) {}
    });
    // The early bar is clickable before /api/boot answers: closing it does
    // what the close button will do.
    var early = existingBar();
    if (early && early.getAttribute('data-early') === '1') {
      var eb = early.querySelector('.site-announcement-close');
      if (eb) eb.addEventListener('click', function () {
        try { localStorage.setItem(DISMISS_KEY, early.getAttribute('data-text') || ''); } catch (e) {}
        early.remove();
      });
    }
    // The announcement rides the /api/boot call the text-override block above
    // already made (window.__botcBoot); the standalone endpoint is the fallback.
    // The answer is kept in localStorage for the next page's early paint.
    (window.__botcBoot || fetch('/api/announcement').then(function (r) { return r.json(); }))
      .then(function (d) {
        if (!d) return;   // unreachable: leave the early bar as it is
        var ann = d.announcement || null;
        try { localStorage.setItem(CACHE_KEY, JSON.stringify({ ts: Date.now(), ann: ann })); } catch (e) {}
        show(ann);
      })
      .catch(function () {});
  })();

  /* ── The wiki's logo ──
     Every page draws the logo from fixed addresses (/assets/logo/…), which
     the Worker answers with the version in use and the browser keeps for an
     hour. /api/boot names that version. When it is not the one this browser
     last saw, the addresses are fetched again past the cache: the pictures
     on this page are swapped, and the next page has the new logo from its
     first paint. A browser that has never been told a version has nothing
     stale to replace. The dashboard calls both functions after a switch. */
  (function () {
    var KEY = 'botc_logo';
    // The sizes a page draws. The other two (icon, og) are only ever fetched
    // by other sites.
    var FILES = ['mark.webp', 'wordmark.png', 'favicon.png', 'hero.webp'];
    function fileOf(u) {
      var m = /\/assets\/logo\/([a-z]+\.(?:webp|png))(?:[?#]|$)/.exec(String(u || ''));
      return m ? m[1] : '';
    }
    function refresh() {
      return Promise.all(FILES.map(function (file) {
        return fetch('/assets/logo/' + file, { cache: 'reload' })
          .then(function (r) { return r.ok ? r.blob() : null; })
          .then(function (blob) {
            if (!blob) return;
            var fresh = URL.createObjectURL(blob);
            Array.prototype.forEach.call(document.images || [], function (img) {
              if (fileOf(img.src) === file) img.src = fresh;
            });
            Array.prototype.forEach.call(document.querySelectorAll('link[rel~="icon"], link[rel="apple-touch-icon"]'), function (link) {
              if (fileOf(link.href) === file) link.href = fresh;
            });
          })
          .catch(function () {});
      }));
    }
    function seen(id) { try { localStorage.setItem(KEY, String(id || '')); } catch (e) {} }
    window.SiteLogo = { refresh: refresh, seen: seen };
    (window.__botcBoot || Promise.resolve(null)).then(function (d) {
      if (!d || typeof d.logo !== 'string') return;
      var last = null;
      try { last = localStorage.getItem(KEY); localStorage.setItem(KEY, d.logo); } catch (e) { return; }
      if (last !== null && last !== d.logo) refresh();
    });
  })();

  /* ── "This page is Partial" notice: closeable, like the announcement ──
     The notice itself is server-rendered (partialNoticeHTML in worker.js) and
     only ever served to the page's owner or an admin, so anything found here
     already belongs to whoever is looking at it.

     Dismissal is remembered per page AND per outstanding gap: closing it
     silences the notice for what is missing right now, and filling part of
     that in brings it back for the rest. That mirrors the announcement bar,
     where dismissing one message does not silence the next.

     A dismissed notice is removed before paint by a one-line inline script the
     Worker prints after it; this block is what writes the key it reads, and
     re-checks it in case that script did not run. */
  (function () {
    var KEY = 'botc_partial_dismissed';
    var MAX = 200;                       // keep the map from growing forever
    var note = document.querySelector('.page-notice-partial[data-partial-slug]');
    if (!note) return;
    var btn = note.querySelector('.page-notice-close');
    if (!btn) return;
    var slug = note.getAttribute('data-partial-slug');
    var sig = note.getAttribute('data-partial-sig') || '';
    function read() {
      try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch (e) { return {}; }
    }
    if (read()[slug] === sig) { note.remove(); return; }
    btn.addEventListener('click', function () {
      var m = read();
      m[slug] = sig;
      var keys = Object.keys(m);
      // Object key order is insertion order for string keys, so the oldest
      // entries are the ones at the front.
      if (keys.length > MAX) {
        keys.slice(0, keys.length - MAX).forEach(function (k) { delete m[k]; });
      }
      try { localStorage.setItem(KEY, JSON.stringify(m)); } catch (e) {}
      note.remove();
    });
  })();

  /* ── Script-count badge on Script Builder nav links ── */
  var SCRIPT_KEY = 'botc_script';
  function scriptCount() {
    try {
      var list = JSON.parse(localStorage.getItem(SCRIPT_KEY));
      return Array.isArray(list) ? list.length : 0;
    }
    catch (e) { return 0; }
  }
  function updateScriptBadge() {
    var n = scriptCount();
    // Every nav link to the Script Builder (root or ../, clean or .html)
    var links = findLinks('script');
    links.forEach(function (a) {
      var badge = a.querySelector('.script-badge');
      if (n > 0) {
        if (!badge) {
          badge = document.createElement('span');
          badge.className = 'script-badge';
          a.appendChild(badge);
        }
        badge.textContent = n;
      } else if (badge) {
        badge.remove();
      }
    });
  }
  window.updateScriptBadge = updateScriptBadge;
  if (window.BotcData && window.BotcData.toolSession) {
    window.BotcData.toolSession().then(function (session) {
      SCRIPT_KEY = session.key('botc_script');
      updateScriptBadge();
    });
  } else updateScriptBadge();
  window.addEventListener('storage', function (e) { if (e.key === SCRIPT_KEY) updateScriptBadge(); });

  /* ── Tools link in the crumb nav, mirroring Script Builder (desktop top bar) ──
     One nav entry for the whole toolbox: the Token Tool, Grimoire Forge,
     Icon Forge, the Script Builder and the creator icons all live on /tools. */
  (function () {
    document.querySelectorAll('.crumb').forEach(function (crumb) {
      if (findLinks('tools', crumb).length) return;
      var sb = findLinks('script', crumb)[0];
      if (!sb) return;
      var sep = document.createElement('span'); sep.className = 'sep'; sep.textContent = '\u00b7';
      var link = document.createElement('a'); link.href = ROOT + 'tools'; link.textContent = 'Tools';
      crumb.insertBefore(sep, sb.nextSibling);
      crumb.insertBefore(link, sep.nextSibling);
    });
  })();

  /* ── Articles link (crumb nav), after Collections ──
     Standalone articles (/articles) are the wiki-wide writing: guides,
     essays, design notes. Injected here like Tools so no page's hand-copied
     top bar has to change. */
  (function () {
    document.querySelectorAll('.crumb').forEach(function (crumb) {
      if (findLinks('articles', crumb).length) return;
      var co = findLinks('all-collections', crumb)[0];
      if (!co) return;
      var sep = document.createElement('span'); sep.className = 'sep'; sep.textContent = '\u00b7';
      var link = document.createElement('a'); link.href = ROOT + 'articles'; link.textContent = 'Articles';
      crumb.insertBefore(sep, co.nextSibling);
      crumb.insertBefore(link, sep.nextSibling);
    });
  })();

  /* ── "Create a Character" link in the crumb nav (desktop top bar) ──
     Injected after Script Builder, i.e. BEFORE Tools, so the Account
     link (added later, anchored on Tools) stays the last child —
     header-redesign.css styles .crumb a:last-child as the outlined button. */
  (function () {
    document.querySelectorAll('.crumb').forEach(function (crumb) {
      if (findLinks('create', crumb).length) return;
      var sb = findLinks('script', crumb)[0];
      if (!sb) return;
      var sep = document.createElement('span'); sep.className = 'sep'; sep.textContent = '·';
      var link = document.createElement('a'); link.href = ROOT + 'create'; link.textContent = 'Create a Character';
      crumb.insertBefore(sep, sb.nextSibling);
      crumb.insertBefore(link, sep.nextSibling);
    });
  })();

  /* ── Account link (crumb bar + mobile nav), based on login state ── */
  (function () {
    // One answer per page, from data.js: no request at all for a reader with
    // no login hint, and never a second /api/me for the same page.
    window.botcMePromise = window.BotcData.me();
    window.botcMePromise.then(paintAccount).catch(function () {});

    // A page restored from the back/forward cache still shows whoever was
    // logged in when it was first drawn. If the hint says that has changed
    // (logged out in another tab, or logged in since), ask again and repaint.
    var paintedIn = null;
    window.addEventListener('pageshow', function (e) {
      if (!e.persisted) return;
      // Unchanged: the unread count is still looked at again, from the
      // answer kept for a minute, as a page loaded afresh would.
      var same = paintedIn !== null && window.BotcData.loginHint() === paintedIn;
      if (same && !paintedIn) return;
      window.botcMePromise = window.BotcData.me(same ? { again: true } : { fresh: true });
      window.botcMePromise.then(paintAccount).catch(function () {});
    });

    function paintAccount(me) {
      var loggedIn = !!(me && me.loggedIn);
      paintedIn = loggedIn;
      var label = loggedIn ? 'My Account' : 'Log In';
      var href = ROOT + (loggedIn ? 'account' : 'login');
      var unread = (loggedIn && me.unreadMessages) || 0;
      // Little mail icon + count, appended to "My Account" links when there
      // is unread mail. Clicking it goes straight to /messages.
      function mailFlag() {
        // span, not <a>: it lives inside the account link (nested anchors are
        // invalid). Clicking it jumps to /messages instead of the account page.
        var wrap = document.createElement('span');
        wrap.className = 'mail-flag';
        wrap.title = unread + ' unread message' + (unread === 1 ? '' : 's');
        wrap.addEventListener('click', function (e) {
          e.preventDefault(); e.stopPropagation();
          location.href = ROOT + 'messages';
        });
        wrap.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" width="1em" height="1em" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-2px"><rect width="20" height="16" x="2" y="4" rx="2"/><path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7"/></svg>';
        var b = document.createElement('span');
        b.className = 'script-badge';
        b.textContent = unread > 99 ? '99+' : unread;
        wrap.appendChild(b);
        return wrap;
      }
      function flagAccountLink(a) {
        if (unread > 0 && !a.querySelector('.mail-flag')) a.appendChild(mailFlag());
      }
      // A repaint (back/forward restore) starts from the counts it is given.
      document.querySelectorAll('.crumb .mail-flag, .nav-dropdown .mail-flag').forEach(function (f) { f.remove(); });
      // Hardcoded "Login" links (e.g. the homepage crumb + hamburger) flip
      // to "My Account" once logged in. Nav/crumb links only — never links
      // inside page content. A restored page logged out since flips back.
      document.querySelectorAll('.crumb a, .nav-dropdown a').forEach(function (a) {
        if (loggedIn ? linkMatches(a, 'login') : linkMatches(a, 'account')) { a.href = href; a.textContent = label; }
      });
      // mobile nav dropdown
      var drop = document.getElementById('nav-dropdown');
      if (drop && !findLinks('account', drop).length && !findLinks('login', drop).length) {
        var a = document.createElement('a');
        a.href = href; a.textContent = label;
        drop.appendChild(a);
      }
      if (loggedIn && drop) {
        var navAcct = findLinks('account', drop)[0];
        if (navAcct) flagAccountLink(navAcct);
      }
      // desktop crumb bar (after Tools, like the Tools injection)
      document.querySelectorAll('.crumb').forEach(function (crumb) {
        if (findLinks('account', crumb).length || findLinks('login', crumb).length) return;
        var anchor = findLinks('tools', crumb)[0] || findLinks('script', crumb)[0];
        if (!anchor) return;
        var sep = document.createElement('span'); sep.className = 'sep'; sep.textContent = '·';
        var link = document.createElement('a'); link.href = href; link.textContent = label;
        crumb.insertBefore(sep, anchor.nextSibling);
        crumb.insertBefore(link, sep.nextSibling);
      });
      if (loggedIn) {
        document.querySelectorAll('.crumb').forEach(function (crumb) {
          var acct = findLinks('account', crumb)[0];
          if (acct) flagAccountLink(acct);
        });
      }
    }
  })();

  /* ── Search ──
     The box in the top bar. As you type it shows the best few matches of
     every kind (characters, scripts, collections, creators, users, wiki
     pages, news, tags and the site's own pages), grouped; Enter or the last
     row opens /search with everything and the filters. The matching is
     assets/search-core.js, the same engine /search uses, fetched with its
     data the first time the box is touched. */
  (function () {
    var input = document.getElementById('search-input');
    var drop  = document.getElementById('search-drop');
    if (!input || !drop) return;
    var index = null, loading = null;

    // The Favorites / Add to Script buttons under each character result's
    // icon (assets/card-actions.js, which needs favorites.js for the heart).
    // Most pages have neither, so they are fetched alongside the feeds the
    // first time the box warms up — never twice, since a second copy of
    // favorites.js would be a second list. A failure costs the buttons only.
    function ensureQuickActions() {
      if (window.CardActions) return Promise.resolve();
      var B = window.BotcData;
      return (window.Favorites ? Promise.resolve() : B.script('favorites.js'))
        .then(function () { return window.CardActions ? null : B.script('card-actions.js'); })
        .catch(function () { /* results draw without the buttons */ });
    }

    function ensureData() {
      // A partial index (a feed besides the characters failed) still answers
      // searches, but the next warm-up asks for the missing parts again.
      if (index && !index.partial) return Promise.resolve(index);
      if (loading) return loading;
      var B = window.BotcData;
      // When the engine is already on the page (/search loads it), the feeds
      // start downloading in this same tick.
      loading = Promise.all([
        window.BotcSearch ? window.BotcSearch.load(ROOT)
          : B.script('search-core.js').then(function () { return window.BotcSearch.load(ROOT); }),
        ensureQuickActions()
      ]).then(function (res) {
        index = res[0];
        loading = null;
        return index;
      }, function (err) {
        // A failed load must not poison every later search this visit.
        loading = null;
        throw err;
      });
      return loading;
    }

    // How many of each kind the preview may show, and in all. The kinds are
    // drawn in the order of their best match, so a set's own page is never
    // pushed out by the characters whose "Appears in" repeats its name.
    var GROUP_LIMIT = { character: 5, script: 3, collection: 3, creator: 3, user: 3, wikipage: 2, news: 2, tag: 3, site: 2 };
    var MAX_ROWS = 10;
    function preview(res) {
      var groups = {}, order = [], rows = 0;
      for (var i = 0; i < res.mixed.length && rows < MAX_ROWS; i++) {
        var r = res.mixed[i], t = r.item.type;
        if (!groups[t]) groups[t] = [];
        if (groups[t].length >= GROUP_LIMIT[t]) continue;
        if (!groups[t].length) order.push(t);
        groups[t].push(r);
        rows++;
      }
      return order.map(function (t) { return { type: t, rows: groups[t] }; });
    }

    // On mobile the topbar dropdown (.search-wrap) is display:none, so the
    // nav search would render results invisibly. Mirror them into an in-flow
    // box inside the mobile nav instead.
    var navResults = null;
    function navResultsBox() {
      if (navResults) return navResults;
      var nav = document.getElementById('nav-dropdown');
      if (!nav) return null;
      navResults = document.createElement('div');
      navResults.className = 'nav-search-results';
      var ns = nav.querySelector('.nav-dropdown-search');
      if (ns && ns.nextSibling) nav.insertBefore(navResults, ns.nextSibling);
      else nav.appendChild(navResults);
      return navResults;
    }

    function resultsPage(q) { return ROOT + 'search?q=' + encodeURIComponent(q); }

    function render(res, q) {
      var html;
      if (!res.total) {
        html = '<div class="search-empty">Nothing found for “' + esc(q) + '”</div>';
      } else {
        html = preview(res).map(function (g) {
          return '<div class="search-group-label" role="presentation">' + esc(window.BotcSearch.TYPE_LABEL[g.type]) + '</div>' +
            g.rows.map(function (r) { return rowHTML(r.item, res.tokens); }).join('');
        }).join('') +
          '<a class="search-all" href="' + esc(resultsPage(q)) + '" role="option">See all ' + res.mixed.length +
          ' result' + (res.mixed.length === 1 ? '' : 's') + ' for “' + esc(q) + '” →</a>';
      }
      drop.innerHTML = html;
      var nb = navResultsBox();
      if (nb) nb.innerHTML = html;
    }

    // An image field is either a path inside assets/ or a whole URL somebody
    // pasted — 45 published characters host their icon on another site and
    // have no `art` at all. Prefixing 'assets/' onto one of those (or onto
    // the `undefined` of a character with no `art`) is what put the site's
    // own favicon in the search results where the character's icon belongs.
    function assetSrc(v) {
      return /^(?:https?:)?\/\//i.test(v) ? v : (ROOT + 'assets/' + v);
    }
    // The same order as thumbSrc() in render-page.js, which is what every
    // card on the wiki draws through: the 192px thumbnail of `art`
    // (thumb/{file}.webp, versioned by the row's `v` so it caches for a
    // year), then `image` (a string or the first of a list), then the favicon.
    function charThumb(c) {
      if (c.official) return ROOT + 'assets/icons-sm/' + String(c.id || '').toLowerCase().replace(/[^a-z0-9]/g, '') + '.webp';
      var ver = c.v ? '?v=' + encodeURIComponent(String(c.v)) : '';
      if (c.art && /^art\/[^/]+$/.test(c.art)) return ROOT + 'assets/thumb/' + c.art.slice(4) + '.webp' + ver;
      if (c.art) return assetSrc(c.art) + ver;
      if (typeof c.image === 'string' && c.image) return assetSrc(c.image);
      if (Array.isArray(c.image) && c.image[0]) return assetSrc(c.image[0]);
      return ROOT + 'assets/logo/favicon.png';
    }
    function pageThumb(p) {
      var img = p.logo || p.header;
      var ver = img && p.v && !/^(?:https?:)?\/\//i.test(img)
        ? (img.indexOf('?') === -1 ? '?' : '&') + 'v=' + encodeURIComponent(String(p.v)) : '';
      return img ? assetSrc(img) + ver : (ROOT + 'assets/logo/favicon.png');
    }
    function clip(s, n) { s = String(s || ''); return s.length > n ? s.slice(0, n) + '…' : s; }
    function thumbHTML(src, round) {
      return '<img class="search-result-thumb' + (round ? ' round' : '') + '" src="' + esc(src) + '" alt="" ' +
        'onerror="this.onerror=null;this.src=\'' + ROOT + 'assets/logo/favicon.png\'">';
    }
    function iconHTML(glyph, cls) {
      return '<span class="search-result-icon' + (cls ? ' ' + cls : '') + '" aria-hidden="true">' + glyph + '</span>';
    }
    function countLabel(d) {
      var bits = [];
      if (d.characters) bits.push(d.characters + ' character' + (d.characters === 1 ? '' : 's'));
      if (d.scripts) bits.push(d.scripts + ' script' + (d.scripts === 1 ? '' : 's'));
      if (d.collections) bits.push(d.collections + ' collection' + (d.collections === 1 ? '' : 's'));
      return bits.join(' · ');
    }
    function rowHTML(item, tokens) {
      var mark = function (t) { return window.BotcSearch.mark(t, tokens); };
      var d = item.data, pic = '', name = mark(item.name), sub = '', subClass = '';
      switch (item.type) {
        case 'character':
          subClass = GOOD[d.team] ? ' good' : d.team === 'other' ? ' other' : '';
          return '<a class="search-result" href="' + esc(item.href) + '" role="option"' + (d.official ? ' target="_blank" rel="noopener"' : '') + '>' +
            '<span class="card-side">' + thumbHTML(charThumb(d)) +
            (window.CardActions ? window.CardActions.slotHTML(d) : '') + '</span>' +
            '<div class="search-result-info">' +
            '<span class="search-result-name">' + name +
              (d.official ? ' <span class="page-class page-class-official">Official</span>' : '') + '</span>' +
            '<span class="search-result-type' + subClass + '">' + esc(TEAM_LABEL[d.team] || d.team || '') + '</span>' +
            '<span class="search-result-ability">' + mark(clip(d.ability, 90)) + '</span>' +
            '</div></a>';
        case 'script':
        case 'collection':
          pic = thumbHTML(pageThumb(d));
          sub = mark(clip(d.tagline || d.description || d.author || '', 90));
          break;
        case 'creator':
          // markHTML is drawn by the Worker (the search index), never typed.
          pic = d.avatarUrl ? thumbHTML(d.avatarUrl, true)
            : iconHTML(d.markHTML || '\u00b7', 'round');
          sub = esc(countLabel(d)) + (d.username ? ' · @' + mark(d.username) : '');
          break;
        case 'user':
          pic = d.avatarUrl ? thumbHTML(d.avatarUrl, true) : iconHTML('@', 'round');
          sub = '@' + mark(d.username);
          break;
        case 'wikipage':
          pic = iconHTML('<span class="ico ico-book"></span>');
          sub = mark(clip([d.parentName, d.author ? 'by ' + d.author : ''].filter(Boolean).join(' · '), 90));
          break;
        case 'news':
          pic = thumbHTML(ROOT + 'assets/logo/favicon.png');
          sub = mark(clip(d.summary, 90));
          break;
        case 'tag':
          pic = d.kind === 'team' ? iconHTML('', 'search-team-dot search-team-' + esc(d.team)) : iconHTML('#');
          sub = (d.kind === 'team' ? 'Team' : 'Tag') + ' · ' + d.count + ' character' + (d.count === 1 ? '' : 's');
          break;
        default:
          pic = thumbHTML(ROOT + 'assets/logo/favicon.png');
          sub = esc(d.desc || d.kind || '');
      }
      return '<a class="search-result" href="' + esc(item.href) + '" role="option">' + pic +
        '<div class="search-result-info">' +
        '<span class="search-result-name">' + name + '</span>' +
        (sub ? '<span class="search-result-ability">' + sub + '</span>' : '') +
        '</div></a>';
    }

    function open() { drop.hidden = false; input.setAttribute('aria-expanded', 'true'); }
    function close() {
      searchToken++;
      drop.hidden = true;
      input.setAttribute('aria-expanded', 'false');
      if (navResults) navResults.innerHTML = '';
    }

    var searchToken = 0;
    function updateSearch() {
      var q = input.value.trim();
      // A lone minus is the start of a word being left out ("-poison"), not
      // a search for everything.
      if (!q || /^-+$/.test(q)) { close(); return; }
      var token = ++searchToken;
      function show() {
        if (token !== searchToken || input.value.trim() !== q) return;
        render(index.search(q), q);
        open();
      }
      // A search of the local index takes a millisecond or two, so there is
      // no typing delay. While loading, ensureData shares one request and
      // only the latest query may paint; clearing, Escape and outside clicks
      // cancel it too.
      if (index) show();
      else ensureData().then(show).catch(function () {
        if (token === searchToken) close();
      });
    }
    // Enter: the full results. On /search itself the page takes the query
    // rather than reloading.
    function goToResults(q) {
      q = String(q || '').trim();
      if (!q) return;
      close();
      if (window.SearchPage) { window.SearchPage.set(q); return; }
      location.href = resultsPage(q);
    }
    function warmSearch() { ensureData().catch(function () {}); }
    input.addEventListener('input', updateSearch);
    input.addEventListener('focus', function () {
      warmSearch();
      if (input.value.trim()) updateSearch();
    });
    // The phone's field mirrors input into the hidden topbar field, but
    // focus, Enter and Escape are separate events and need the same handling.
    var mobileInput = document.getElementById('nav-search-input');
    if (mobileInput) {
      mobileInput.addEventListener('focus', function () {
        input.value = mobileInput.value;
        warmSearch();
        if (input.value.trim()) updateSearch();
      });
      mobileInput.addEventListener('keydown', function (e) {
        if (e.key === 'Escape') close();
        else if (e.key === 'Enter' && !e.isComposing) { if (e.preventDefault) e.preventDefault(); goToResults(mobileInput.value); }
      });
    }
    var menuButton = document.getElementById('hamburger');
    if (menuButton) menuButton.addEventListener('click', close);
    function links() { return Array.prototype.slice.call(drop.querySelectorAll('a.search-result, a.search-all')); }
    input.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') { close(); input.blur(); return; }
      // Not while an input method is still composing (Chinese, Japanese…):
      // that Enter picks the characters, it does not search.
      if (e.key === 'Enter' && !e.isComposing) { if (e.preventDefault) e.preventDefault(); goToResults(input.value); return; }
      if (e.key === 'ArrowDown') { var f = links()[0]; if (f) { e.preventDefault(); f.focus(); } }
    });
    drop.addEventListener('keydown', function (e) {
      // Arrow keys move between results, also from a result's quick-action
      // buttons (card-actions.js), which sit inside the result's link. The
      // group labels are skipped.
      var cur = document.activeElement;
      if (cur && cur.closest && cur.closest('.search-result')) cur = cur.closest('.search-result');
      var all = links(), at = all.indexOf(cur);
      if (e.key === 'ArrowDown') { e.preventDefault(); if (all[at + 1]) all[at + 1].focus(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); if (at > 0) all[at - 1].focus(); else input.focus(); }
      else if (e.key === 'Escape') { close(); input.focus(); }
    });
    document.addEventListener('click', function (e) {
      var w = document.getElementById('search-wrap');
      if (navResults && navResults.contains(e.target)) return; // tapping a mobile result
      if (mobileInput && mobileInput.contains(e.target)) return;
      if (w && !w.contains(e.target)) close();
    });
    var sw = document.getElementById('search-wrap');
    if (sw) {
      sw.addEventListener('mouseenter', warmSearch);
      sw.addEventListener('pointerdown', warmSearch);
    }
  })();

  /* ── Mobile nav ── */
  (function () {
    var btn = document.getElementById('hamburger');
    var drop = document.getElementById('nav-dropdown');
    if (!btn || !drop) return;
    // Inject the Tools link into the nav once, on every page (root-aware).
    if (!findLinks('tools', drop).length) {
      var ttLink = document.createElement('a');
      ttLink.href = ROOT + 'tools';
      ttLink.textContent = 'Tools';
      var sb = findLinks('script', drop)[0];
      if (sb) drop.insertBefore(ttLink, sb.nextSibling); else drop.appendChild(ttLink);
    }
    // Articles after Collections, matching the desktop crumb order.
    if (!findLinks('articles', drop).length) {
      var arLink = document.createElement('a');
      arLink.href = ROOT + 'articles';
      arLink.textContent = 'Articles';
      var co = findLinks('all-collections', drop)[0];
      if (co) drop.insertBefore(arLink, co.nextSibling); else drop.appendChild(arLink);
    }
    // "Create a Character" sits between Script Builder and Tools, matching
    // the desktop crumb order.
    if (!findLinks('create', drop).length) {
      var ccLink = document.createElement('a');
      ccLink.href = ROOT + 'create';
      ccLink.textContent = 'Create a Character';
      var sbc = findLinks('script', drop)[0];
      if (sbc) drop.insertBefore(ccLink, sbc.nextSibling); else drop.appendChild(ccLink);
    }
    // Every way to it on any page counts towards the Gambler badge.
    document.addEventListener('click', function (e) {
      var a = e.target.closest && e.target.closest('a[href]');
      if (a && a.pathname === '/random' && a.host === location.host) window.BotcData.badgeEvent('gambler');
    });
    // Random Character link (/random is a Worker route, so the path is absolute).
    if (!drop.querySelector('a[href="/random"]')) {
      var rcLink = document.createElement('a');
      rcLink.href = '/random';
      rcLink.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" width="1em" height="1em" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-2px;margin-right:6px"><rect width="12" height="12" x="2" y="10" rx="2" ry="2"/><path d="m17.92 14 3.5-3.5a2.24 2.24 0 0 0 0-3l-5-4.92a2.24 2.24 0 0 0-3 0L10 6"/><path d="M6 18h.01"/><path d="M10 14h.01"/><path d="M15 6h.01"/><path d="M18 9h.01"/></svg>Random Character';
      var tt = findLinks('tools', drop)[0];
      if (tt) drop.insertBefore(rcLink, tt.nextSibling); else drop.appendChild(rcLink);
    }
    var here = (location.pathname.split('/').pop() || 'index').replace(/\.html$/, '');
    drop.querySelectorAll('a').forEach(function (a) {
      var h = (a.getAttribute('href') || '').replace(/\.html$/, '');
      if (h === here || (here === 'index' && (h === '/' || h === '../' || h === './'))) a.classList.add('active');
    });
    // The menu is position:fixed, so it hangs at the bar's BOTTOM edge in
    // viewport terms — not at the bar's height. The two agree only while
    // the bar is at the top of the screen; a DRAFT bar, the Partial notice
    // or the announcement banner sits above it in the flow, and until that
    // scrolls away the bar's bottom is lower by exactly that much. Measured
    // by height, the open menu covered the whole bar, hamburger included,
    // on every draft page.
    function positionDrop() {
      var tb = document.querySelector('.topbar');
      if (tb) drop.style.top = Math.max(0, tb.getBoundingClientRect().bottom) + 'px';
    }
    btn.addEventListener('click', function () {
      positionDrop();
      var open = drop.classList.toggle('open');
      btn.classList.toggle('open', open);
      btn.setAttribute('aria-expanded', open ? 'true' : 'false');
      // Don't auto-focus the search field on open — that pops the mobile
      // keyboard uninvited. The keyboard appears only when the user taps
      // the search field themselves.
    });
    var navSearch = document.getElementById('nav-search-input');
    var topSearch = document.getElementById('search-input');
    if (navSearch && topSearch) {
      navSearch.addEventListener('input', function () {
        topSearch.value = navSearch.value;
        topSearch.dispatchEvent(new Event('input'));
      });
      navSearch.addEventListener('keydown', function (e) {
        if (e.key === 'Escape') { drop.classList.remove('open'); btn.classList.remove('open'); btn.setAttribute('aria-expanded', 'false'); }
      });
    }
    window.addEventListener('resize', positionDrop);
    // The bar moves while whatever sits above it scrolls away; keep the
    // open menu hanging off it.
    window.addEventListener('scroll', function () {
      if (drop.classList.contains('open')) positionDrop();
    }, { passive: true });
    document.addEventListener('click', function (e) {
      if (!btn.contains(e.target) && !drop.contains(e.target)) {
        drop.classList.remove('open'); btn.classList.remove('open'); btn.setAttribute('aria-expanded', 'false');
      }
    });
  })();

  /* ── Site chrome is never machine-translated ──
     Chrome's translator (and every other one that honours the standard
     attribute) rewrites the DOM it translates: text nodes are re-wrapped in
     <font> elements, and a run of inline siblings is re-emitted as ONE
     sentence with its inline tags moved to wherever the translation put
     them. The menu's links are inline while it is closed (display:none
     blockifies nothing), and the ones this file adds — Random Character
     with its dice, the Edit clone, My Account — came back as one wrapped
     row, the dice on a line of its own and an empty bordered Edit box. The
     top bar's crumb row is the same shape. Nothing in either needs
     translating for the menu to work, so both are left alone. */
  document.querySelectorAll('.topbar, .nav-dropdown').forEach(function (el) {
    el.setAttribute('translate', 'no');
  });
})();

/* ── Redesigned top bar: .stuck while it is pinned to the top of the screen ──
   header-redesign.css then paints the bar's colour and damask into the strip
   ABOVE it, which Chrome for Android leaves open for a moment when its
   address bar slides away. Only while pinned: before that, an announcement,
   a draft bar or the Partial notice can sit above the bar and must stay
   visible. A bar with nothing above it counts as pinned at the very top,
   where the extra paint is above the page and never seen. */
(function () {
  var tb = document.querySelector('.topbar');
  if (!tb) return;
  var queued = false;
  function check() {
    queued = false;
    tb.classList.toggle('stuck', tb.getBoundingClientRect().top <= 0.5);
  }
  function onScroll() {
    if (!queued) { queued = true; requestAnimationFrame(check); }
  }
  window.addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('resize', onScroll, { passive: true });
  /* an announcement or notice drawn in above the bar moves it with no scroll */
  if ('ResizeObserver' in window) new ResizeObserver(onScroll).observe(document.body);
  check();
})();

/* ── Redesigned top bar: Edit button placement (editable pages) ──
   Editable server-rendered pages (/c/, /s/, /collection/, /p/, /news/) carry
   <a class="edit-link" id="edit-btn"> in the brand group; charpage.js /
   pageview.js / wikipage.js set its href and un-hide it BEFORE this file runs
   (script order). Move it to the end of the nav row on desktop, and clone it
   into the hamburger dropdown for mobile (where the nav row is hidden).
   Guarded on display so a hidden/inactive button is never surfaced.

   Exposed as a function AND called immediately, because news pages can only
   decide whether to show it after asking /api/me — by the time that answer
   lands this file has long since run and bailed on a hidden button. Calling
   it again is safe: moving the button to a place it already sits is a no-op,
   and the mobile clone is guarded on its own id. */
window.placeEditButton = function () {
  var editBtn = document.getElementById('edit-btn');
  if (!editBtn || editBtn.style.display === 'none') return;
  var crumb = document.querySelector('.crumb');
  if (crumb) crumb.appendChild(editBtn);
  var dropdown = document.getElementById('nav-dropdown');
  if (dropdown && !document.getElementById('edit-btn-mobile')) {
    var clone = editBtn.cloneNode(true);
    clone.id = 'edit-btn-mobile';
    clone.classList.add('edit-link-clone');
    clone.style.display = '';
    dropdown.appendChild(clone);
  }
};
window.placeEditButton();

/* Auto-growing textareas: every edit form on the site expands to fit its
   content as you type, so long fields (abilities, descriptions, strategy
   notes) don't hide text behind a scrollbar. Opt out with class="no-autosize"
   (used for the big JSON paste box on mass-upload). Pages that fill textareas
   after load — the character/collection/script editors — can call
   window.autosizeTextareas() to re-fit once the values are in. */
(function () {
  function fit(ta) {
    if (!ta || ta.tagName !== 'TEXTAREA' || ta.classList.contains('no-autosize')) return;
    ta.style.overflowY = 'hidden';
    BotcData.fitHeight(ta, function () { return ta.scrollHeight + 2; });
  }
  function fitAll() {
    Array.prototype.forEach.call(document.querySelectorAll('textarea'), fit);
  }
  window.autosizeTextareas = fitAll;
  document.addEventListener('input', function (e) { fit(e.target); });
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', fitAll);
  } else {
    fitAll();
  }
})();

/* ── Prefetch the reading pages a reader is about to open ──
   Cloudflare's Speed Brain only speculates on pages its CDN caches, and none
   of the Worker's pages are (characters, scripts, collections, wiki pages,
   news, creators). So the wiki states its own rules: when a pointer rests on
   (or a finger lands on) a link to a READING page, Chrome fetches it, and the
   tap that follows opens it with no wait.

   - `prefetch`, never `prerender`: a prerender runs the page's scripts,
     which would count the view and fire requests for a page nobody opened.
   - An allowlist, not a blocklist: only these addresses, on this origin
     (a pattern with no host is this host). Editors, /random, /api, the
     account pages and log-out are simply never on it. Links that open a new
     tab, are nofollow or carry data-no-prefetch are left alone.
   - `moderate` waits for hover or touch, so scrolling past a grid of 700
     cards fetches nothing.
   The published HTML is the same for every reader (see "Caching" in
   CLAUDE.md), so a prefetched copy is the copy they would have got. The
   Worker does not count a prefetch as a view (bumpView); the page counts
   itself below if it is actually shown. Browsers without speculation rules
   ignore all of this. */
(function () {
  try {
    if (!HTMLScriptElement.supports || !HTMLScriptElement.supports('speculationrules')) return;
    var rules = {
      prefetch: [{
        source: 'document',
        where: { and: [
          { href_matches: [
            '/c/*', '/s/*', '/collection/*', '/p/*', '/news/*', '/u/*', '/author',
            '/', '/all-characters', '/scripts', '/all-collections', '/team', '/tag', '/tags',
            '/creators', '/articles', '/news', '/jinxes'
          ] },
          { not: { selector_matches: '[rel~="nofollow"], [target="_blank"], [download], [data-no-prefetch]' } }
        ] },
        eagerness: 'moderate'
      }]
    };
    var s = document.createElement('script');
    s.type = 'speculationrules';
    s.textContent = JSON.stringify(rules);
    document.head.appendChild(s);
  } catch (e) { /* no speculation, no harm */ }
})();

/* ── A page shown from a prefetch counts its own view ──
   The Worker skips a prefetch when counting views (the reader may never open
   it), and opening it then shows that copy without asking the Worker again.
   So the page says it was shown: one beacon to /api/view, which applies the
   same bot filter and daily counter, and only for a published page. A page
   loaded normally was counted when it was served and sends nothing. */
(function () {
  try {
    var nav = performance.getEntriesByType && performance.getEntriesByType('navigation')[0];
    if (!nav || nav.deliveryType !== 'navigational-prefetch' || !navigator.sendBeacon) return;
    if (window.PAGE_DRAFT || window.WIKI_PAGE_DRAFT) return;
    var type = window.PAGE_TYPE, slug = window.PAGE_SLUG;
    if (window.WIKI_PAGE_SLUG) { type = 'wikipage'; slug = window.WIKI_PAGE_SLUG; }
    if (!type || !slug) return;
    navigator.sendBeacon('/api/view', JSON.stringify({ type: type, slug: slug }));
  } catch (e) { /* analytics never break a page */ }
})();

/* ── A profile picture that will not load ──
   A Discord picture's address dies when its owner changes it over there, and
   the wiki learns the new one at their next login. Until then the page shows
   what it shows for somebody with no picture, never a broken image. One
   listener for every page: `error` does not bubble, but it can be captured. */
(function () {
  var AVATAR = /^https:\/\/cdn\.discordapp\.com\/|\/assets\/avatars\/u\d+\./;
  function letter(el) {
    var t = String((el && el.textContent) || '').trim().replace(/^@/, '');
    return (Array.from(t)[0] || '?').toUpperCase();
  }
  function swap(img, cls, text) {
    var s = document.createElement('span');
    s.className = cls;
    s.setAttribute('aria-hidden', 'true');
    s.textContent = text;
    img.replaceWith(s);
  }
  function drop(img) {
    if (!img || img.tagName !== 'IMG' || !AVATAR.test(img.src) || !img.parentNode) return;
    if (img.classList.contains('cmt-avatar')) return swap(img, 'cmt-avatar cmt-avatar-letter', letter(img.parentNode));
    if (img.classList.contains('creator-av')) return swap(img, 'creator-sym', '\u00b7');
    if (img.classList.contains('cr-av')) return img.remove();
    var box = img.closest('.dm-avatar, .profile-avatar, .avatar');
    if (box) box.textContent = letter(box.parentNode);
  }
  document.addEventListener('error', function (e) { drop(e.target); }, true);
  // One that failed before this script ran.
  Array.prototype.forEach.call(document.images || [], function (img) {
    if (img.complete && !img.naturalWidth && img.getAttribute('loading') !== 'lazy') drop(img);
  });
})();
