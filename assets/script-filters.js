/* The filter card and the tiles on /scripts.

   The rules (rows, blank, passes, apply) are plain functions over the
   browse feed with no DOM, so the tests read them directly; mount() is the
   card itself, built from the same furniture as the character filter
   (.filter-bar and friends in styles.css) and answering taps the same way:
   a chip goes on, then struck out, then off.

   Browser, and Node for the tests. */
(function () {
  'use strict';
  var TEENSY_MAX = 15, LARGE_MIN = 36;
  // [key, label, title, test]
  var SIZES = [
    ['teensy', 'Teensyville', TEENSY_MAX + ' characters or fewer.', function (r) { return r.count <= TEENSY_MAX; }],
    ['standard', 'Standard', (TEENSY_MAX + 1) + ' to ' + (LARGE_MIN - 1) + ' characters.', function (r) { return r.count > TEENSY_MAX && r.count < LARGE_MIN; }],
    ['large', 'Large', LARGE_MIN + ' characters or more.', function (r) { return r.count >= LARGE_MIN; }]
  ];
  var MIXES = [
    ['homebrew', 'All homebrew', 'No official characters.', function (r) { return r.count > 0 && !r.official; }],
    ['mixed', 'Mixed', 'Homebrew and official characters.', function (r) { return r.official > 0 && r.official < r.count; }],
    ['official', 'All official', 'Only official characters.', function (r) { return r.count > 0 && r.official === r.count; }]
  ];
  // [key, label, the direction it is usually read in]
  var SORTS = [['added', 'Date added', 'desc'], ['updated', 'Last updated', 'desc'], ['name', 'Name', 'asc'], ['size', 'Characters', 'desc']];
  function sortDir(k) { var s = SORTS.filter(function (x) { return x[0] === k; })[0]; return s ? s[2] : 'desc'; }

  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function fold(s) {
    return String(s == null ? '' : s).toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/['\u2018\u2019]/g, '');
  }
  function authorsOf(sc) {
    var split = typeof window !== 'undefined' && window.splitCreators;
    if (split) return split(sc.author);
    return String(sc.author || '').split(',').map(function (x) { return x.trim(); }).filter(Boolean);
  }

  /* One row per script: the feed's own object plus what the filters ask. */
  function rows(scripts) {
    return scripts.map(function (sc, i) {
      var chars = Array.isArray(sc.characters) ? sc.characters : [];
      var authors = authorsOf(sc), tags = Array.isArray(sc.tags) ? sc.tags : [];
      return {
        sc: sc, slug: sc.slug, name: String(sc.name || ''), at: i, updated: parseInt(sc.v || '0', 36) || 0,
        chars: chars, count: chars.length,
        official: chars.filter(function (c) { return String(c).indexOf('off-') === 0; }).length,
        authors: authors, tags: tags, curata: !!sc.curata,
        text: fold([sc.name, sc.author, sc.tagline, sc.description, tags.join(' ')].join(' '))
      };
    });
  }

  function blank() {
    return { q: '', tags: {}, tagMode: 'all', sizes: {}, mixes: {}, curata: 0, fav: {}, statusMode: 'any', authors: {}, authorMode: 'any', chars: {}, sort: 'added', dir: 'desc', view: 'cards' };
  }
  function split(map) {
    var on = [], off = [];
    Object.keys(map || {}).forEach(function (k) { (map[k] > 0 ? on : off).push(k); });
    return { on: on, off: off };
  }
  // One value per script, so two chips on mean either.
  function oneOf(map, table, r) {
    var s = split(map);
    function is(k) { var t = table.filter(function (x) { return x[0] === k; })[0]; return !!t && t[3](r); }
    return (!s.on.length || s.on.some(is)) && !s.off.some(is);
  }
  // How the picked ones combine: the select in a group's label, the same
  // rule as CharFilters.combine().
  var MODES = [['all', 'all of'], ['any', 'any of'], ['one', 'only one of']];
  function combine(mode, hits, total) {
    return !total || (mode === 'any' ? hits > 0 : mode === 'one' ? hits === 1 : hits === total);
  }
  // Several per script.
  function manyOf(map, list, mode) {
    var s = split(map);
    function has(k) { return list.indexOf(k) !== -1; }
    return combine(mode, s.on.filter(has).length, s.on.length) && !s.off.some(has);
  }
  // Status: Curata and the favorite lists are one row, so one rule.
  function statusOf(r, st, ctx) {
    var map = {}, has = [];
    if (st.curata) map.curata = st.curata;
    if (r.curata) has.push('curata');
    if (ctx && ctx.listOf) {
      Object.keys(st.fav).forEach(function (k) { map['fav' + k] = st.fav[k]; });
      has.push('fav' + ctx.listOf(r.slug));
    }
    return manyOf(map, has, st.statusMode);
  }
  function passes(r, st, ctx) {
    var words = fold(st.q).split(/\s+/).filter(Boolean);
    if (!words.every(function (w) { return r.text.indexOf(w) !== -1; })) return false;
    if (!oneOf(st.sizes, SIZES, r) || !oneOf(st.mixes, MIXES, r)) return false;
    return statusOf(r, st, ctx) && manyOf(st.tags, r.tags, st.tagMode) &&
      manyOf(st.authors, r.authors, st.authorMode) && manyOf(st.chars, r.chars, 'all');
  }
  function apply(list, st, ctx) {
    var flip = st.dir === 'asc' ? 1 : -1;
    var key = st.sort === 'size' ? function (r) { return r.count; } : st.sort === 'updated' ? function (r) { return r.updated; } : function (r) { return r.at; };
    return list.filter(function (r) { return passes(r, st, ctx); }).sort(function (a, b) {
      return st.sort === 'name' ? flip * a.name.localeCompare(b.name) || a.at - b.at : flip * (key(a) - key(b)) || b.at - a.at;
    });
  }
  function activeCount(st) {
    var n = (st.q.trim() ? 1 : 0) + (st.curata ? 1 : 0);
    ['tags', 'sizes', 'mixes', 'fav', 'authors', 'chars'].forEach(function (k) { n += Object.keys(st[k] || {}).length; });
    return n;
  }

  /* ── the tile ── The script image where there is one, else the banner or
     the logo, else the name. A tag on it is a chip of the filter. */
  function pic(sc) {
    var P = window.PageRender, s = sc.sheets && sc.sheets[0];
    if (s) return '<img src="assets/' + esc(s.thumb || s.src) + '" width="' + (s.w || 3) + '" height="' + (s.h || 4) + '" alt="" loading="lazy" decoding="async">';
    var b = sc.header || sc.logo;
    if (b) return '<img class="sc-art" src="' + esc(P.imgSrc('', b, sc.v)) + '"' + P.responsiveAttrs('', b, sc.v, '120px') + ' alt="" loading="lazy" decoding="async">';
    return '<span class="sc-name">' + esc(sc.name) + '</span>';
  }
  function card(r) {
    var sc = r.sc, blurb = sc.tagline || sc.description || '', href = 's/' + encodeURIComponent(sc.slug);
    return '<article class="sc-card' + (sc.sheets ? ' has-sheet' : '') + '">' +
      '<a class="sc-pic" href="' + esc(href) + '" tabindex="-1" aria-hidden="true">' + pic(sc) + '</a>' +
      '<div class="sc-body"><h3><a href="' + esc(href) + '">' + esc(sc.name) + '</a>' + (r.curata ? window.classBadgeHTML('curata') : '') + '</h3>' +
      '<p class="sc-by">' + (sc.author ? '<span>' + esc(sc.author) + '</span> &middot; ' : '') + r.count + '&nbsp;character' + (r.count === 1 ? '' : 's') + '</p>' +
      (blurb ? '<p class="sc-blurb">' + esc(blurb) + '</p>' : '') +
      (r.tags.length ? '<p class="sc-tags">' + r.tags.map(function (t) { return '<button type="button" data-sf-tag="' + esc(t) + '">' + esc(t) + '</button>'; }).join('') + '</p>' : '') +
      '</div></article>';
  }

  /* ── the card ── opts: scripts, bar, toggle, grid, count, reset, views */
  function mount(opts) {
    var bar = opts.bar, grid = opts.grid, all = rows(opts.scripts), st = blank(), names = Object.create(null), favData = null;
    var F = window.Favorites, T = window.ScriptTags;
    var used = Object.create(null), authors = Object.create(null);
    all.forEach(function (r) {
      r.tags.forEach(function (t) { used[t] = (used[t] || 0) + 1; });
      r.authors.forEach(function (a) { authors[a] = (authors[a] || 0) + 1; });
    });
    function n(test) { return all.filter(test).length; }
    function chip(kind, k, label, title, num) {
      return '<button type="button" class="filter-chip' + (kind === 'curata' ? ' filter-chip-curata' : '') + '" data-sf="' + kind + '" data-k="' + esc(k) + '"' + (title ? ' title="' + esc(title) + '"' : '') + '>' +
        esc(label) + (num == null ? '' : ' (' + num + ')') + '</button>';
    }
    function group(label, body, attrs) { return '<div class="filter-group"' + (attrs || '') + '><span class="filter-group-label">' + label + '</span>' + body + '</div>'; }
    function chips(table, kind) {
      var on = table.map(function (t) { var c = n(t[3]); return c ? chip(kind, t[0], t[1], t[2], c) : ''; }).filter(Boolean);
      return on.length > 1 ? '<div class="filter-chips">' + on.join('') + '</div>' : '';
    }
    function mode(key, what) {
      return ' <select class="filter-select filter-mode" data-mode="' + key + '" aria-label="How picked ' + what + ' combine" title="All of: every one picked. Any of: at least one. Only one of: exactly one.">' +
        MODES.map(function (m) { return '<option value="' + m[0] + '">' + m[1] + '</option>'; }).join('') + '</select>';
    }
    function combo(id, ph) {
      return '<div class="filter-chip-selected-row" id="sf-' + id + '-on"></div><div class="cf-creator-combo"><input type="search" class="filter-search" id="sf-' + id + '" placeholder="' + ph + '" autocomplete="off" role="combobox" aria-expanded="false" aria-controls="sf-' + id + '-list" aria-label="' + ph + '"><div class="cf-creator-drop" id="sf-' + id + '-list" role="listbox" hidden></div></div>';
    }
    var tagGroups = T.GROUPS.map(function (g) {
      var on = g[1].filter(function (t) { return used[t[0]]; });
      return on.length ? '<span class="sf-tagset">' + esc(g[0]) + '</span>' + on.map(function (t) { return chip('tags', t[0], t[0], t[1]); }).join('') : '';
    }).join('');
    var sizes = chips(SIZES, 'sizes'), mixes = chips(MIXES, 'mixes'), nCur = n(function (r) { return r.curata; });
    bar.innerHTML =
      group('Search', '<input type="search" class="filter-search" id="sf-q" placeholder="Name, author or words" autocomplete="off" aria-label="Search scripts">', ' style="flex:1 1 190px"') +
      group('Sort', '<select class="filter-select" id="sf-sort">' + SORTS.map(function (s) { return '<option value="' + s[0] + '">' + s[1] + '</option>'; }).join('') + '</select>') +
      group('Order', '<select class="filter-select" id="sf-dir" aria-label="Sort direction"><option value="asc">Ascending</option><option value="desc">Descending</option></select>') +
      (tagGroups ? '<div class="filter-group sf-wide"><span class="filter-group-label">Tag' + mode('tagMode', 'tags') + '</span><div class="filter-chips">' + tagGroups + '</div></div>' : '') +
      (sizes ? group('Size', sizes) : '') + (mixes ? group('Characters', mixes) : '') +
      group('Status' + mode('statusMode', 'statuses'), '<div class="filter-chips">' + (nCur ? chip('curata', '1', 'Curata', 'Scripts the wiki admins have picked out.', nCur) : '') + '<span class="fc-favs" id="sf-favs" hidden></span></div>', nCur ? ' id="sf-status"' : ' id="sf-status" hidden') +
      group('Includes', combo('chars', 'Character')) + group('Author' + mode('authorMode', 'authors'), combo('authors', 'Author'));
    bar.hidden = false;
    // Nothing to combine with one chip.
    function statusMode() { bar.querySelector('[data-mode="statusMode"]').hidden = bar.querySelectorAll('[data-sf="curata"], [data-fav-list]').length < 2; }
    statusMode();
    function id(x) { return bar.querySelector('#sf-' + x); }

    function draw() {
      var out = apply(all, st, { listOf: favData && F ? function (slug) { return F.listOf(favData, 'script', slug); } : null });
      grid.className = 'sc-grid' + (st.view === 'sheets' ? ' sc-sheets' : '');
      grid.innerHTML = out.map(card).join('') || '<p class="sc-none">No scripts match.</p>';
      opts.count.textContent = (out.length === all.length ? '' : out.length + ' of ') + all.length + ' scripts';
      var c = activeCount(st);
      opts.reset.hidden = !c;
      opts.toggle.innerHTML = 'Filters' + (c ? ' (' + c + ')' : '') + ' <span class="filter-toggle-arrow">&#9662;</span>';
    }
    function paint() {
      bar.querySelectorAll('[data-sf]').forEach(function (b) {
        var kind = b.getAttribute('data-sf'), v = kind === 'curata' ? st.curata : st[kind][b.getAttribute('data-k')] || 0;
        b.classList.toggle('active', v > 0);
        b.classList.toggle('active-exclude', v < 0);
      });
      opts.views.querySelectorAll('[data-view]').forEach(function (b) { b.setAttribute('aria-pressed', String(b.getAttribute('data-view') === st.view)); });
      id('sort').value = st.sort; id('dir').value = st.dir;
      bar.querySelectorAll('[data-mode]').forEach(function (s) { s.value = st[s.getAttribute('data-mode')]; });
      if (id('q').value !== st.q) id('q').value = st.q;
      combos.forEach(function (c) { c.picked(); });
    }
    function changed() { paint(); draw(); }
    function cycle(map, k) { var v = map[k] || 0; if (!v) map[k] = 1; else if (v > 0) map[k] = -1; else delete map[k]; }

    bar.addEventListener('click', function (e) {
      var b = e.target.closest('[data-sf]');
      if (!b) return;
      var kind = b.getAttribute('data-sf');
      if (kind === 'curata') st.curata = st.curata === 0 ? 1 : st.curata > 0 ? -1 : 0;
      else cycle(st[kind], b.getAttribute('data-k'));
      changed();
    });

    /* A search box whose matches drop down under it; what is picked becomes
       a chip. items() is asked on focus, since the character list is only
       fetched when somebody wants it. */
    function wireCombo(kind, items) {
      var input = id(kind), list = id(kind + '-list'), on = id(kind + '-on'), found = [], cur = 0, open = false, src = null, failed = false;
      function drop() {
        var q = fold(input.value);
        found = !open || !src ? [] : src.filter(function (x) { return !st[kind][x[0]] && (!q || x[2].indexOf(q) !== -1); })
          .sort(function (a, b) { return q ? (b[2].indexOf(q) === 0) - (a[2].indexOf(q) === 0) : 0; }).slice(0, 60);
        cur = 0;
        list.innerHTML = found.map(function (x, i) {
          return '<button type="button" class="cf-creator-opt' + (i ? '' : ' on') + '" role="option" data-pick="' + esc(x[0]) + '">' + esc(x[1]) + (x[3] ? ' <small>' + esc(x[3]) + '</small>' : '') + '</button>';
        }).join('') || (open ? '<p class="cf-creator-none">' + (failed ? 'Could not load the list.' : src ? 'No match' : 'Loading') + '</p>' : '');
        list.hidden = !open;
        input.setAttribute('aria-expanded', String(open));
      }
      function pick(k) { st[kind][k] = 1; input.value = ''; changed(); drop(); }
      function show() {
        open = true; failed = false; drop();
        if (!src) Promise.resolve(items()).then(function (l) { src = l; drop(); }, function () { failed = true; drop(); });
      }
      input.addEventListener('focus', show);
      input.addEventListener('blur', function () { open = false; drop(); });
      input.addEventListener('input', function () { open = true; drop(); });
      input.addEventListener('keydown', function (e) {
        var o = list.querySelectorAll('.cf-creator-opt');
        if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && o.length) {
          e.preventDefault();
          o[cur].classList.remove('on');
          cur = Math.max(0, Math.min(o.length - 1, cur + (e.key === 'ArrowDown' ? 1 : -1)));
          o[cur].classList.add('on'); o[cur].scrollIntoView({ block: 'nearest' });
        } else if (e.key === 'Enter') { e.preventDefault(); if (found[cur]) pick(found[cur][0]); }
        else if (e.key === 'Escape') { open = false; drop(); }
      });
      list.addEventListener('mousedown', function (e) { e.preventDefault(); });
      list.addEventListener('click', function (e) { var b = e.target.closest('[data-pick]'); if (b) pick(b.getAttribute('data-pick')); });
      return { picked: function () {
        on.innerHTML = Object.keys(st[kind]).map(function (k) { return chip(kind, k, names[k] || k); }).join('');
        on.querySelectorAll('button').forEach(function (b) { b.className = 'filter-chip ' + (st[kind][b.getAttribute('data-k')] > 0 ? 'active' : 'active-exclude'); });
      } };
    }
    function characterItems() {
      // Only what is on some script: anything else could only empty the page.
      var on = Object.create(null);
      all.forEach(function (r) { r.chars.forEach(function (c) { on[c] = (on[c] || 0) + 1; }); });
      return Promise.all([window.BotcData.json('characters.json?fields=grid'), fetch('assets/roles.json').then(function (r) { if (!r.ok) throw new Error('roles'); return r.json(); })]).then(function (l) {
        var many = Object.create(null), out = [];
        l[1].forEach(function (o) { if (on['off-' + o.id]) out.push(['off-' + o.id, o.name, fold(o.name), 'official']); });
        l[0].forEach(function (c) { if (on[c.slug]) out.push([c.slug, c.name, fold(c.name), c.creator || '']); });
        out.forEach(function (x) { many[x[2]] = (many[x[2]] || 0) + 1; names[x[0]] = x[1]; });
        out.forEach(function (x) { if (many[x[2]] < 2) x[3] = ''; });
        return out.sort(function (a, b) { return a[1].localeCompare(b[1]); });
      });
    }
    var combos = [
      wireCombo('chars', characterItems),
      wireCombo('authors', function () {
        return Object.keys(authors).sort(function (a, b) { return a.localeCompare(b); }).map(function (a) { return [a, a, fold(a), String(authors[a])]; });
      })
    ];

    var frame = 0;
    id('q').addEventListener('input', function () { st.q = id('q').value; cancelAnimationFrame(frame); frame = requestAnimationFrame(draw); });
    id('sort').addEventListener('change', function (e) { st.sort = e.target.value; st.dir = sortDir(st.sort); changed(); });
    id('dir').addEventListener('change', function (e) { st.dir = e.target.value; changed(); });
    bar.querySelectorAll('[data-mode]').forEach(function (s) { s.addEventListener('change', function () { st[s.getAttribute('data-mode')] = s.value; changed(); }); });
    opts.reset.addEventListener('click', function () { var v = st.view; st = blank(); st.view = v; changed(); if (favChips) favChips.paint(); });
    opts.views.addEventListener('click', function (e) { var b = e.target.closest('[data-view]'); if (b) { st.view = b.getAttribute('data-view'); changed(); } });
    grid.addEventListener('click', function (e) {
      var b = e.target.closest('[data-sf-tag]');
      if (!b) return;
      st.tags[b.getAttribute('data-sf-tag')] = 1;
      changed();
      opts.count.scrollIntoView({ block: 'center' });
    });
    opts.toggle.hidden = false;
    opts.toggle.addEventListener('click', function () {
      var open = bar.classList.toggle('open');
      opts.toggle.classList.toggle('open', open);
      opts.toggle.setAttribute('aria-expanded', String(open));
    });

    // ?tag= (a tag on a script's page) and ?favorites=1 (the account page)
    var asked = new URLSearchParams(location.search), wantFav = asked.get('favorites') === '1';
    var tag = asked.get('tag') && T.sanitizeScriptTags([asked.get('tag')])[0];
    if (tag) st.tags[tag] = 1;

    // Favorite lists, once the reader's own arrive (favorites.js).
    var favChips = null;
    if (F && F.listChips) {
      favChips = F.listChips(id('favs'), {
        state: function () { return st.fav; },
        load: function () { return F.lists().then(function (d) { favData = d; return d; }); },
        count: function (d, l) { return n(function (r) { return F.listOf(d, 'script', r.slug) === l; }); },
        onPick: draw
      });
      var favLoad = function () {
        favChips.refresh().then(function (r) {
          id('status').hidden = !nCur && !r.any;
          statusMode();
          if (wantFav && r.any && id('favs').querySelector('[data-fav-list="0"]')) { wantFav = false; st.fav[0] = 1; favChips.paint(); r.active = true; }
          if (r.was || r.active) draw();
        });
      };
      favLoad();
      F.onChange(favLoad);
    }

    // Back (or a reload) finds the page as it was left.
    var kept = window.BotcData.keep('scripts2', function () { return { st: st, names: names, open: bar.classList.contains('open') }; });
    if (kept && kept.st) {
      var b = blank();
      Object.keys(b).forEach(function (k) { if (kept.st[k] != null && typeof kept.st[k] === typeof b[k]) st[k] = kept.st[k]; });
      Object.keys(kept.names || {}).forEach(function (k) { names[k] = kept.names[k]; });
      if (favChips) favChips.paint();
      if (kept.open) opts.toggle.click();
    }
    changed();
  }

  var api = { rows: rows, blank: blank, apply: apply, activeCount: activeCount, card: card, mount: mount, SIZES: SIZES, MIXES: MIXES, TEENSY_MAX: TEENSY_MAX };
  if (typeof window !== 'undefined') window.ScriptFilters = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
