/* tool-shell.js — the parts the tool pages share: the Script Builder
 * (script-builder.js), the Token Tool (token-tool.js) and Icon Forge
 * (iconforge/app.js). The Grimoire (grimoire.js) takes the script search only.
 *
 *   ToolShell.drawer(opts)       the side panel, a drawer below 900px
 *   ToolShell.tabs(list, opts)   a tab strip and its panels, by keyboard too
 *   ToolShell.wikiPicker(host)   find a script or collection of this wiki
 *   ToolShell.wikiPages()        that list, for a page that draws its own
 *   ToolShell.findPages(rows, q) the rows of it a search finds, best first
 *   ToolShell.rank(name, q)      how well a name answers a search
 *   ToolShell.fold(text)         lower case, accents off
 *
 * Browser only, no dependencies but data.js. Styles: .sbx-* and .tsh-* in
 * assets/tools.css.
 */
(function () {
  'use strict';

  var NARROW = '(max-width: 900px)';

  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;')
      .replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function fold(s) {
    return String(s == null ? '' : s).normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
      .replace(/[\u2019']/g, '').toLowerCase().trim();
  }

  /* 0 the name itself, 1 a name starting with it, 2 a word in the name
     starting with it, 3 anywhere in the name, 4 not in the name. Enter in a
     panel's search takes the lowest, so "imp" is the Imp and not the
     Impresario, whichever the list shows first. */
  function rank(name, q) {
    var n = fold(name);
    q = fold(q);
    if (!q) return 4;
    if (n === q || n === 'the ' + q) return 0;
    var i = n.indexOf(q);
    if (i === 0) return 1;
    if (i === -1) return 4;
    return (' ' + n).indexOf(' ' + q) !== -1 ? 2 : 3;
  }
  function best(list, q, nameOf) {
    var top = null, at = 5;
    list.forEach(function (x) {
      var r = rank(nameOf(x), q);
      if (r < at) { at = r; top = x; }
    });
    return top;
  }

  /* ── the drawer ──
     Shut on a narrow screen, the panel is out of the Tab order and hidden
     from a screen reader as well as off screen. Opening it moves focus in;
     closing it gives focus back to whatever opened it.
       side, scrim, opener, closer   the elements (opener: the bar's button)
       focus()                       what gets focus when it opens
       lock                          class on <html> while open ('sbx-locked')
       escape()                      return false to leave Escape alone
       onChange(open)                after every change                      */
  function drawer(o) {
    var mq = window.matchMedia ? window.matchMedia(NARROW) : { matches: false };
    var from = null;
    function isOpen() { return o.side.classList.contains('on'); }
    function sync() {
      var shut = mq.matches && !isOpen();
      o.side.inert = shut;
      if (shut) o.side.setAttribute('aria-hidden', 'true'); else o.side.removeAttribute('aria-hidden');
      if (o.opener) o.opener.setAttribute('aria-expanded', isOpen() ? 'true' : 'false');
    }
    function set(on) {
      o.side.classList.toggle('on', on);
      if (o.scrim) o.scrim.classList.toggle('on', on);
      if (o.lock) document.documentElement.classList.toggle(o.lock, on && mq.matches);
      sync();
      if (o.onChange) o.onChange(on);
    }
    function open(opener) {
      var was = isOpen();
      if (!was) from = opener || document.activeElement;
      set(true);
      if (was || !mq.matches) return;
      var f = (o.focus && o.focus()) || o.closer;
      if (f) f.focus();
    }
    function close() {
      var was = isOpen(), inside = o.side.contains(document.activeElement);
      set(false);
      if (was && mq.matches && (inside || document.activeElement === document.body)) {
        var back = from && from.isConnected && from !== document.body ? from : o.opener;
        if (back && back.focus) back.focus();
      }
      from = null;
    }
    if (o.opener) o.opener.addEventListener('click', function () { open(o.opener); });
    if (o.closer) o.closer.addEventListener('click', close);
    if (o.scrim) o.scrim.addEventListener('click', close);
    if (o.escape) {
      document.addEventListener('keydown', function (e) {
        if (e.key !== 'Escape' || e.defaultPrevented || !mq.matches || !isOpen() || o.escape() === false) return;
        e.preventDefault();
        close();
      });
    }
    // Turned wide while open: it is the side panel again, not a drawer.
    function resized() { if (!mq.matches && isOpen()) set(false); else sync(); }
    if (mq.addEventListener) mq.addEventListener('change', resized);
    else if (mq.addListener) mq.addListener(resized);
    sync();
    return { open: open, close: close, isOpen: isOpen, narrow: function () { return mq.matches; } };
  }

  /* ── tabs ──
     `list` is the role="tablist" element. Each tab names its panel:
     tab[attr] === panel[attr]. One tab is in the Tab order; Left, Right,
     Home and End move between them, as readers of a tab list expect.
       attr      'data-tab' unless said otherwise
       panels    the panel elements
       select    called with the name when a tab is picked by hand
     show(name) only paints: the page decides what a tab means.              */
  var made = 0;
  function tabs(list, o) {
    var attr = o.attr || 'data-tab';
    var all = [].slice.call(list.querySelectorAll('[' + attr + ']'));
    var panels = [].slice.call(o.panels || []);
    var mine = ++made;
    list.setAttribute('role', 'tablist');
    function nameOf(b) { return b.getAttribute(attr); }
    all.forEach(function (b) {
      b.setAttribute('role', 'tab');
      if (!b.id) b.id = 'tab-' + mine + '-' + nameOf(b);
      panels.forEach(function (p) {
        if (p.getAttribute(attr) !== nameOf(b)) return;
        if (!p.id) p.id = 'panel-' + mine + '-' + nameOf(b);
        p.setAttribute('role', 'tabpanel');
        p.setAttribute('aria-labelledby', b.id);
        b.setAttribute('aria-controls', p.id);
      });
    });
    function show(name) {
      all.forEach(function (b) {
        var on = nameOf(b) === name;
        b.classList.toggle('on', on);
        b.setAttribute('aria-selected', on ? 'true' : 'false');
        b.tabIndex = on ? 0 : -1;
      });
      panels.forEach(function (p) { p.classList.toggle('on', p.getAttribute(attr) === name); });
    }
    list.addEventListener('click', function (e) {
      var b = e.target.closest('[role="tab"]');
      if (b && all.indexOf(b) !== -1) o.select(nameOf(b));
    });
    list.addEventListener('keydown', function (e) {
      var i = all.indexOf(document.activeElement), n = all.length;
      if (i === -1 || e.ctrlKey || e.metaKey || e.altKey) return;
      var to = e.key === 'ArrowRight' ? (i + 1) % n
        : e.key === 'ArrowLeft' ? (i + n - 1) % n
        : e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : -1;
      if (to === -1) return;
      e.preventDefault();
      o.select(nameOf(all[to]));
      all[to].focus();
    });
    var first = all.filter(function (b) { return b.classList.contains('on'); })[0] || all[0];
    if (first) show(nameOf(first));
    return { show: show, names: all.map(nameOf) };
  }

  /* ── the wiki's scripts and collections, by name ──
     Nothing is fetched until load() (or the box is touched). The results are
     drawn once the typing pauses: replacing nodes on every keystroke ends
     the box's undo step. onPick({type, key, name, author}, button).        */
  var PICK_MAX = 40;
  var feed = null;
  function pages() {
    if (feed) return feed;
    var get = function (u) { return window.BotcData.json(u); };
    feed = Promise.all([get('scripts.json?fields=browse'), get('collections.json?fields=browse')]).then(function (r) {
      var out = [];
      r[0].forEach(function (s) {
        if (s && s.slug) out.push({ type: 'script', key: s.slug, name: s.name || s.slug, author: s.author || '', count: (s.characters || []).length });
      });
      r[1].forEach(function (c) {
        var k = c && (c.id || c.slug);
        if (k) out.push({ type: 'collection', key: k, name: c.displayName || c.name || k, author: c.author || '' });
      });
      out.forEach(function (x) { x.q = fold(x.name + ' ' + x.author); });
      return out.sort(function (a, b) { return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }); });
    });
    feed.catch(function () { feed = null; });
    return feed;
  }
  function findPages(rows, text) {
    var q = fold(text), words = q.split(/\s+/).filter(Boolean);
    var hits = rows.filter(function (x) { return words.every(function (w) { return x.q.indexOf(w) !== -1; }); });
    if (!q) return hits;
    return hits.map(function (x, i) { return { x: x, r: rank(x.name, q), i: i }; })
      .sort(function (a, b) { return a.r - b.r || a.i - b.i; }).map(function (h) { return h.x; });
  }
  function wikiPicker(host, o) {
    host.classList.add('tsh-pick');
    host.innerHTML = '<input type="search" class="tsh-q" autocomplete="off" spellcheck="false" enterkeyhint="search" ' +
      'placeholder="Search by name or author" aria-label="Search scripts and collections">' +
      '<div class="tsh-list" aria-live="polite"></div>';
    var box = host.querySelector('.tsh-q'), list = host.querySelector('.tsh-list');
    var rows = null, shown = [], timer = 0, loading = false, entered = false;
    function draw() {
      clearTimeout(timer);
      timer = 0;
      if (!rows) return;
      var hits = findPages(rows, box.value);
      shown = hits.slice(0, PICK_MAX);
      list.innerHTML = shown.map(function (x, i) {
        return '<button type="button" class="tsh-row" data-i="' + i + '"><span class="tsh-name">' + esc(x.name) + '</span>' +
          '<span class="tsh-meta">' + (x.type === 'script' ? 'Script' + (x.count ? ', ' + x.count + ' characters' : '') : 'Collection') +
          (x.author ? ', by ' + esc(x.author) : '') + '</span></button>';
      }).join('') + (hits.length > shown.length ? '<p class="tsh-note">' + (hits.length - shown.length) + ' more. Type to narrow it.</p>' : '') +
        (hits.length ? '' : '<p class="tsh-note">Nothing matches that.</p>');
      list.scrollTop = 0;
    }
    function take() {
      entered = false;
      if (box.value.trim() && shown[0]) list.querySelector('.tsh-row').click();
    }
    function load() {
      if (rows || loading) return;
      loading = true;
      list.innerHTML = '<p class="tsh-note">Loading\u2026</p>';
      pages().then(function (r) { loading = false; rows = r; draw(); if (entered) take(); }, function () {
        loading = false;
        list.innerHTML = '<p class="tsh-note">Could not load the list. <button type="button" class="tsh-again">Try again</button></p>';
      });
    }
    box.addEventListener('focus', load);
    box.addEventListener('input', function () { entered = false; clearTimeout(timer); timer = setTimeout(draw, 150); });
    box.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter' || e.isComposing) return;
      e.preventDefault();
      if (!rows) { entered = true; load(); return; }   // once the list is in
      draw();
      take();
    });
    list.addEventListener('click', function (e) {
      if (e.target.closest('.tsh-again')) { load(); return; }
      var b = e.target.closest('.tsh-row');
      if (b) o.onPick(shown[Number(b.getAttribute('data-i'))], b);
    });
    return { load: load, focus: function () { load(); box.focus(); } };
  }

  window.ToolShell = { drawer: drawer, tabs: tabs, wikiPicker: wikiPicker, wikiPages: pages, findPages: findPages, rank: rank, best: best, fold: fold, NARROW: NARROW };
})();
