/* The All Characters filter box: team, tag, source, status and creator chips,
   plus Sort and Group. Data-driven: it filters an ARRAY of characters (the
   grid feed rows) and hands back the list to draw, so the page can draw only
   what is on screen (viewport.js) instead of 2,400 cards.

   Used by all-characters.html and by the /search page, so the two offer one
   filter with one set of rules. card-filters.js is the other filter box: it
   filters cards already in the DOM (collection and creator pages) and stays
   separate for that reason.

   CharFilters.mount(opts) -> controller
     opts.bar, opts.toggle   the #filter-bar box and its mobile "Filters" button
     opts.list               the characters the chips are built from
     opts.sourceOf(c)        'collection' | 'script' | null, for the Source chips
     opts.sorts              [[value, label]] offered in Sort, in order:
                             'relevance' | 'name' | 'recent' | 'ability'
     opts.defaultSort        defaults to the first sort
     opts.defaultGroup       'team' (a section per team), 'none', 'author' or 'set'
     opts.order(c)           the row's feed position, for "Recently added"
     opts.onChange()         called after every change; the page redraws
   controller
     state, apply(list), activeCount(), reset(), counts(list)
   counts(list) re-counts the status chips against a new list, which the
   search page does after every query.

   Sort is two boxes: WHAT to sort by, and Ascending / Descending. Picking a
   sort puts the direction on the way that sort is usually read (names A–Z,
   newest first, shortest ability first), and the second box flips it. Best
   match has one direction, so the box is greyed out for it.

   sections(list, group, setOf) lays a filtered list out as the page draws
   it: one section per team, one grid, one section per author, or one per
   script or collection (makeSetOf() builds `setOf`). Both pages that mount
   this box draw through it, so the layouts cannot drift.

   Browser AND Worker (like render.js): no DOM at the top level. The Worker
   (worker/list-pages.js) draws the first screen of /all-characters, /team
   and /tag through card(), barHTML() and batchedHTML(), so the cards in the
   HTML are byte-for-byte the cards the browser would have drawn, and the
   browser adopts them instead of drawing them again. In the Worker the
   helpers that live on `window` in the browser (classBadgeHTML,
   classifyCharacter, isPartial, isCurata, splitCreators, CardActions) are
   handed in through init(). */
(function () {
  'use strict';
  var root = typeof window !== 'undefined' ? window : {};
  var deps = {};
  // The page's own globals in the browser; what init() was given in the Worker.
  function dep(name) { return deps[name] || root[name]; }
  function splitCreators(s) {
    var f = dep('splitCreators');
    return f ? f(s) : [String(s || '').trim()].filter(Boolean);
  }
  function init(o) {
    o = o || {};
    var C = o.Classify || {};
    ['classBadgeHTML', 'classifyCharacter', 'isPartial', 'isCurata'].forEach(function (k) { if (C[k]) deps[k] = C[k]; });
    if (o.splitCreators) deps.splitCreators = o.splitCreators;
    if (o.CardActions) deps.CardActions = o.CardActions;
    if (o.saoCompare) deps.saoCompare = o.saoCompare;
    return api;
  }

  var TEAMS = [
    ['townsfolk', 'Townsfolk'], ['outsider', 'Outsider'],
    ['minion', 'Minion'], ['demon', 'Demon'],
    ['traveller', 'Traveller'], ['fabled', 'Fabled'],
    ['loric', 'Loric'], ['other', 'Other']
  ];
  // Official is a Status chip, not a Source one, so it can be combined with
  // Curata ("Curata or Official"); sourceOf() still answers 'official'.
  var SOURCE_LABELS = [['collection', 'From Collection'], ['script', 'From Script']];
  /* How the picked (included) ones of a group combine: the select in the
     label of Tag, Status, Creator and Common Terms (and Author on /search).
     combine() is the rule: `hits` of the `total` picked ones fit. */
  var MODES = [['all', 'all of'], ['any', 'any of'], ['one', 'only one of']];
  function combine(mode, hits, total) {
    return !total || (mode === 'any' ? hits > 0 : mode === 'one' ? hits === 1 : hits === total);
  }
  function modeHTML(id, what, mode, hidden) {
    return '<select class="filter-select filter-mode" id="' + id + '" aria-label="How picked ' + what + ' combine" ' +
      'title="All of: every one picked. Any of: at least one. Only one of: exactly one."' + (hidden ? ' hidden' : '') + '>' +
      MODES.map(function (m) { return '<option value="' + m[0] + '"' + (m[0] === mode ? ' selected' : '') + '>' + m[1] + '</option>'; }).join('') +
      '</select>';
  }
  var NAME_SORTS = [['name', 'Name'], ['recent', 'Date added'], ['ability', 'Ability length']];
  var GROUP_LABELS = { team: 'By team', author: 'By author', set: 'By script or collection', none: 'All together' };
  /* Common Terms: the openings on the SAO sheet, offered in the drop-down;
     anything else can be typed in. A term matches an ability that has it as
     a whole phrase, any case: "Each night" is not "Each night*", and "(*)"
     takes the asterisk or not. A typed term matches from the start of a
     word ("poison" finds "poisoned"). */
  var COMMON_TERMS = [
    'You start knowing', 'Each night', 'Each night*', 'Each day',
    'Once per game, at night(*)', 'Once per game',
    'On your 1st night', 'On your 1st day',
    'You think', 'You are', 'You do not know',
    'When you die', 'When you learn that you died',
    'If you die', 'If you are "mad"', 'If you', 'If the Demon kills', 'If',
    'All', 'The 1st time'
  ];
  var termCache = Object.create(null);
  function quotes(s) { return String(s || '').replace(/[\u201c\u201d]/g, '"').replace(/[\u2018\u2019]/g, "'"); }
  function hasTerm(ability, term) {
    var re = termCache[term];
    if (!re) {
      var t = quotes(term).trim();
      var body = t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\\\(\\\*\\\)$/, '\\*?');
      re = termCache[term] = new RegExp('(^|[^a-z0-9])' + body + (/\*\)?$/.test(t) ? '(?![a-z0-9])' : COMMON_TERMS.indexOf(term) === -1 ? '(?!\\*)' : '(?![a-z0-9*])'), 'i');
    }
    return re.test(quotes(ability));
  }
  // The direction each sort starts in when it is picked.
  var NATURAL_DIR = { relevance: 'asc', page: 'asc', name: 'asc', recent: 'desc', ability: 'asc', sao: 'asc' };
  // Callers from before the direction box passed the direction inside the
  // sort ('name-desc'); read those as the two halves they now are.
  var LEGACY_SORT = { 'name-asc': ['name', 'asc'], 'name-desc': ['name', 'desc'] };
  function cmpName(a, b) { return String(a.name || '').localeCompare(String(b.name || '')); }
  // Rows read off cards already drawn (card-filters.js) carry their own flags.
  function partialOf(c) { return c._partial != null ? c._partial : dep('isPartial')(c); }
  function curataOf(c) { return c._curata != null ? c._curata : dep('isCurata')(c); }
  var STATUS = [['partial', partialOf], ['curata', curataOf], ['official', function (c) { return !!c.official; }]];

  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;')
      .replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function splitTags(c) { return String(c.tags || '').split(',').map(function (s) { return s.trim(); }).filter(Boolean); }
  function titleCase(s) { return String(s || '').trim().toLowerCase().replace(/(^|[\s\-\/])[a-z]/g, function (m) { return m.toUpperCase(); }); }
  function norm(s) { return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ''); }
  // norm() for telling two set NAMES apart: it keeps every script's letters,
  // or every set named in Chinese would be the same empty key.
  function setNameKey(s) { return String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '') || String(s || ''); }
  // encodeURIComponent throws on half a surrogate pair, and one odd name must
  // not take the whole list down.
  function encURI(s) {
    s = String(s);
    try { return encodeURIComponent(s); } catch (e) {
      return encodeURIComponent(s.replace(/[\ud800-\udbff][\udc00-\udfff]|[\ud800-\udfff]/g,
        function (m) { return m.length > 1 ? m : '\ufffd'; }));
    }
  }

  // Hybrid membership: a character belongs if its "Appears in" matches a
  // collection's match[] OR it's explicitly in include[], minus exclude[].
  function inCollection(c, coll) {
    if ((coll.exclude || []).indexOf(c.slug) !== -1) return false;
    if ((coll.include || []).indexOf(c.slug) !== -1) return true;
    return (coll.match || []).indexOf(norm(c.appearsIn)) !== -1;
  }
  // A character's source category: a collection (Appears in matches a
  // collection) takes precedence over a script (listed in a homebrew script).
  function makeSourceOf(collections, scripts) {
    var inScript = Object.create(null);   // keyed by slugs: no prototype
    (scripts || []).forEach(function (s) { (s.characters || []).forEach(function (sl) { inScript[norm(sl)] = true; }); });
    var colls = (collections || []).filter(function (c) { return !c.standalone; });
    return function (c) {
      if (c.official) return 'official';
      for (var i = 0; i < colls.length; i++) if (inCollection(c, colls[i])) return 'collection';
      if (inScript[norm(c.slug)]) return 'script';
      return null;
    };
  }

  var GOOD = { townsfolk: 1, outsider: 1 };
  var TEAM_LABEL = {};
  TEAMS.forEach(function (t) { TEAM_LABEL[t[0]] = t[1]; });

  // A card's picture: the 192px WebP thumbnail beside the art
  // (thumb/{file}.webp — the Worker serves the original where there is none
  // yet), versioned by the row's `v` so it caches for a year. Same order as
  // PageRender.thumbSrc(); a remote `image` or a missing icon falls back.
  function thumb(c) {
    if (c.official) return 'assets/icons-sm/' + norm(c.id) + '.webp';
    var ver = c.v ? '?v=' + encURI(String(c.v)) : '';
    if (c.art && /^art\/[^/]+$/.test(c.art)) return 'assets/thumb/' + c.art.slice(4) + '.webp' + ver;
    if (c.art) return 'assets/' + c.art + ver;
    if (typeof c.image === 'string' && c.image) return c.image;
    if (Array.isArray(c.image) && c.image[0]) return c.image[0];
    return 'assets/logo/favicon.png';
  }
  // One character card, as the browse pages draw it. `mark` (optional) turns
  // plain text into HTML with the search words highlighted; without it the
  // text is only escaped.
  function card(c, mark) {
    var m = mark || esc;
    var typeClass = GOOD[c.team] ? ' good' : c.team === 'other' ? ' other' : '';
    // An official character has no page here: it opens the official wiki.
    return '<a class="char-card" href="' + esc(c.page) + '"' + (c.official ? ' target="_blank" rel="noopener"' : '') + '>' +
      // The icon, and under it the Favorites / Add to Script quick actions
      // (assets/card-actions.js fills the slot).
      '<span class="card-side">' +
      '<img loading="lazy" decoding="async" class="char-card-thumb" src="' + esc(thumb(c)) + '" alt="' + esc(c.name) + ' art" onerror="this.src=\'assets/logo/favicon.png\'">' +
      (dep('CardActions') ? dep('CardActions').slotHTML(c) : '') + '</span>' +
      '<div class="char-card-info">' +
      '<div class="char-card-name">' + m(c.name) +
        dep('classBadgeHTML')(dep('classifyCharacter')(c), { from: c.curataFrom }) + '</div>' +
      '<div class="char-card-type' + typeClass + '">' + esc(TEAM_LABEL[c.team] || c.team) + '</div>' +
      '<div class="char-card-ability">' + m(c.ability || '') + '</div>' +
      '<span class="char-card-link">View Character →</span>' +
      '</div></a>';
  }

  /* What a mount() is configured with, worked out once: the Sort options in
     order, and where Sort, Order and Group start. Shared by mount() and by
     the Worker, which draws the same bar and the same first screen. */
  function config(opts) {
    opts = opts || {};
    var sorts = (opts.sorts || NAME_SORTS).map(function (s) {
      return LEGACY_SORT[s[0]] ? [LEGACY_SORT[s[0]][0], s[0] === 'name-asc' ? 'Name' : null] : s;
    }).filter(function (s) { return s[1]; });
    if (!sorts.some(function (s) { return s[0] === 'ability'; })) sorts.push(['ability', 'Ability length']);
    if (opts.pageOrder) sorts.unshift(['page', 'Page order']);
    // Steven Approved Order, wherever sao.js is loaded (or handed to init()).
    if (dep('saoCompare') && !sorts.some(function (s) { return s[0] === 'sao'; })) sorts.push(['sao', 'SAO']);
    var legacyDefault = LEGACY_SORT[opts.defaultSort];
    var sort = legacyDefault ? legacyDefault[0] : (opts.defaultSort || sorts[0][0]);
    return {
      sorts: sorts, sort: sort,
      dir: legacyDefault ? legacyDefault[1] : (NATURAL_DIR[sort] || 'asc'),
      group: opts.defaultGroup || 'team',
      // The Group options offered, in order; one or none means no Group box.
      groups: opts.groups || ['team', 'author', 'set', 'none']
    };
  }

  // Creators use the same 3-state include/exclude model as tags and teams
  // (click = include, click again = exclude, third click = off) — there are
  // far too many creators for a dropdown, so they get a search box instead
  // of a chip wall. The Status chips cycle the same way, as numbers:
  // `partial`, `curata`, `official` are 1 (only these), -1 (leave these
  // out) or 0 (off).
  function blankState(cfg) {
    cfg = cfg || config();
    return {
      includeTeams: [], excludeTeams: [], includeTags: [], excludeTags: [],
      includeSources: [], excludeSources: [], includeCreators: [], excludeCreators: [],
      includeTerms: [], excludeTerms: [],
      creatorQuery: '', partial: 0, curata: 0, official: 0,
      // The reader's favorite lists, {listId: 1 | -1}, like the Status chips.
      fav: {},
      // How the picked ones of each group combine (combine()).
      tagMode: 'all', statusMode: 'any', creatorMode: 'any', termMode: 'all',
      sort: cfg.sort, dir: cfg.dir,
      // 'team': one section per team; 'none': every card in one grid, so
      // the sort runs across all of them at once; 'author': one section
      // per creator (see sections()).
      group: cfg.group
    };
  }

  /* What the chips are built from. Only tags that appear in the list are
     offered (on a collection view this keeps the bar from being a wall of
     unused chips); the canonical tag list lives in assets/tags.js. Keyed by
     names, so no prototype: a tag or creator called "constructor" is a key. */
  function barModel(list, sourceOf, sourceLabels) {
    sourceOf = sourceOf || function () { return null; };
    var tagSet = Object.create(null), creatorSet = Object.create(null),
      teamSet = Object.create(null), srcSet = Object.create(null), nPartial = 0, nCurata = 0, nOfficial = 0;
    list.forEach(function (c) {
      teamSet[c.team] = 1;
      splitTags(c).forEach(function (t) { tagSet[titleCase(t)] = 1; });
      // Co-credited pages ("Taiyi (太一), Saki") give every name its own chip.
      splitCreators(c.creator).forEach(function (n) { creatorSet[n] = 1; });
      var s = sourceOf(c); if (s) srcSet[s] = 1;
      if (partialOf(c)) nPartial++;
      if (curataOf(c)) nCurata++;
      if (c.official) nOfficial++;
    });
    return {
      teams: TEAMS.filter(function (t) { return teamSet[t[0]]; }),
      tags: Object.keys(tagSet).sort(),
      creators: Object.keys(creatorSet).sort(function (a, b) { return a.toLowerCase() < b.toLowerCase() ? -1 : 1; }),
      // Source (From Collection / From Script) — collection takes precedence.
      // Only offer the chips whose source actually appears in the list.
      sources: (sourceLabels || SOURCE_LABELS).filter(function (s) { return srcSet[s[0]]; }),
      // The Common Terms some ability here has.
      terms: COMMON_TERMS.filter(function (t) { return list.some(function (c) { return hasTerm(c.ability, t); }); }),
      nPartial: nPartial, nCurata: nCurata, nOfficial: nOfficial
    };
  }

  /* The filter box's markup. A pure string, so the Worker prints exactly
     the box the browser is about to build. `o.favHeart` is the Favorites
     chip's heart (Favorites.heartSVG()); without it there is no chip. */
  function barHTML(model, cfg, o) {
    o = o || {};
    var html = '';
    // Teams
    html += '<div class="filter-group"><span class="filter-group-label">Team</span><div class="filter-chips" id="fc-teams">';
    model.teams.forEach(function (t) {
      html += '<button type="button" class="filter-chip" data-team="' + t[0] + '">' + t[1] + '</button>';
    });
    html += '</div></div>';
    // Tags
    if (model.tags.length) {
      html += '<div class="filter-group"><span class="filter-group-label">Tag ' +
        modeHTML('fc-tagmode', 'tags', 'all') + '</span><div class="filter-chips" id="fc-tags">';
      model.tags.forEach(function (t) { html += '<button type="button" class="filter-chip" data-tag="' + esc(t) + '">' + esc(t) + '</button>'; });
      html += '</div></div>';
    }
    if (model.sources.length) {
      html += '<div class="filter-group"><span class="filter-group-label">Source</span><div class="filter-chips" id="fc-sources">';
      model.sources.forEach(function (s) { html += '<button type="button" class="filter-chip" data-source="' + esc(s[0]) + '">' + esc(s[1]) + '</button>'; });
      html += '</div></div>';
    }
    // Status (Partial / Curata / Official): 3-state like the team chips.
    var nPartial = model.nPartial, nCurata = model.nCurata, nOfficial = model.nOfficial || 0;
    // The favorite-list chips arrive after the bar does (one per list,
    // drawn by Favorites.listChips), and show once something on the page
    // is on a list.
    var wantFav = !!o.favHeart;
    if (nPartial || nCurata || nOfficial || wantFav) {
      html += '<div class="filter-group" id="fc-status-group"' + (nPartial || nCurata || nOfficial ? '' : ' hidden') + '><span class="filter-group-label">Status ' +
        // Nothing to combine with one chip; mount() counts the lists in.
        modeHTML('fc-statusmode', 'statuses', 'any', [nPartial, nCurata, nOfficial].filter(Boolean).length < 2) +
        '</span><div class="filter-chips" id="fc-status">';
      if (nPartial) {
        html += '<button type="button" class="filter-chip" id="fc-partial" title="Unfinished pages: missing tags or almanac text.">Partial (' + nPartial + ')</button>';
      }
      if (nCurata) {
        html += '<button type="button" class="filter-chip filter-chip-curata" id="fc-curata" title="Pages the wiki admins have picked out.">Curata (' + nCurata + ')</button>';
      }
      if (nOfficial) {
        html += '<button type="button" class="filter-chip" id="fc-official" title="The official characters.">Official (' + nOfficial + ')</button>';
      }
      if (wantFav) {
        html += '<span class="fc-favs" id="fc-favs" hidden></span>';
      }
      html += '</div></div>';
    }
    // Creator — a search box with a drop-down of matches, plus 3-state
    // chips for the creators already picked. Nothing is listed until the box
    // is used: the creator list is hundreds long.
    var creators = model.creators;
    if (creators.length > 1) {
      html += '<div class="filter-group filter-group-creators"><span class="filter-group-label">Creator ' +
        modeHTML('fc-creatormode', 'creators', 'any') + '</span>' +
        '<div class="filter-chip-selected-row" id="fc-creator-selected"></div>' +
        '<div class="cf-creator-combo"><input type="search" class="filter-search" id="fc-creator-search" ' +
          'placeholder="Search ' + creators.length + ' creators…" autocomplete="off" aria-label="Search creators" ' +
          'role="combobox" aria-expanded="false" aria-controls="fc-creator-list">' +
        '<div class="cf-creator-drop" id="fc-creator-list" role="listbox" hidden></div></div>' +
        '</div>';
    }
    // Common Terms: the same drop-down, and anything typed can be picked.
    html += '<div class="filter-group filter-group-creators"><span class="filter-group-label">Common Terms ' +
      modeHTML('fc-termmode', 'terms', 'all') + '</span>' +
      '<div class="filter-chip-selected-row" id="fc-terms-selected"></div>' +
      '<div class="cf-creator-combo"><input type="search" class="filter-search" id="fc-terms-search" ' +
        'placeholder="Type or pick a term…" autocomplete="off" aria-label="Common Terms" ' +
        'role="combobox" aria-expanded="false" aria-controls="fc-terms-list">' +
      '<div class="cf-creator-drop" id="fc-terms-list" role="listbox" hidden></div></div>' +
      '</div>';
    // Sort
    html += '<div class="filter-group"><span class="filter-group-label">Sort</span><select class="filter-select" id="fc-sort">' +
      cfg.sorts.map(function (s) {
        return '<option value="' + esc(s[0]) + '"' + (s[0] === cfg.sort ? ' selected' : '') + '>' + esc(s[1]) + '</option>';
      }).join('') +
      '</select></div>';
    // Ascending / descending, right beside Sort.
    html += '<div class="filter-group"><span class="filter-group-label">Order</span><select class="filter-select" id="fc-dir" aria-label="Sort direction"' +
      (cfg.sort === 'relevance' ? ' disabled' : '') + '>' +
      '<option value="asc"' + (cfg.dir === 'asc' ? ' selected' : '') + '>Ascending</option>' +
      '<option value="desc"' + (cfg.dir === 'desc' ? ' selected' : '') + '>Descending</option>' +
      '</select></div>';
    // Group — by team (a section each), by author, by set, or all together.
    if (cfg.groups.length > 1) {
      html += '<div class="filter-group"><span class="filter-group-label">Group</span><select class="filter-select" id="fc-group">' +
        cfg.groups.map(function (g) {
          return '<option value="' + g + '"' + (cfg.group === g ? ' selected' : '') + '>' + GROUP_LABELS[g] + '</option>';
        }).join('') + '</select></div>';
    }
    // Reset
    html += '<div class="filter-group"><span class="filter-group-label">&nbsp;</span><button type="button" class="filter-reset" id="fc-reset">Reset filters</button></div>';
    return html;
  }

  /* A creator's name with their mark after it (assets/creators.js), on the
     picked chips and in the drop-down. */
  function creatorLabel(name) {
    var C = dep('CreatorSymbols');
    var mark = C ? C.markHTMLFor(name, { noFocus: true }) : '';
    return esc(name) + (mark ? ' ' + mark : '');
  }
  // A picked chip above a search box (creators, SAO openings).
  function comboChipHTML(attr, v, cls, label) {
    return '<button type="button" class="filter-chip ' + cls + '" ' + attr + '="' + esc(v) + '">' + label(v) + '</button>';
  }
  /* The drop-down under a search box: every match, scrolling inside
     itself. Picked ones are drawn separately, above. */
  function comboListHTML(attr, matches, query, label, noun) {
    var q = String(query || '').trim();
    if (!matches.length) return q ? '<p class="cf-creator-none">No ' + noun + ' matches “' + esc(q) + '”</p>' : '';
    return matches.map(function (c, i) {
      return '<button type="button" class="cf-creator-opt' + (i ? '' : ' on') + '" role="option" ' + attr + '="' +
        esc(c) + '">' + label(c) + '</button>';
    }).join('');
  }
  function creatorListHTML(matches, query) {
    return comboListHTML('data-creator', matches, query, creatorLabel, 'creator');
  }

  /* The list a state asks for: filtered, then sorted. ctx carries what the
     state cannot: sourceOf(c), the reader's saved set and order(c). */
  function applyState(input, st, ctx) {
    ctx = ctx || {};
    var sourceOf = ctx.sourceOf || function () { return null; };
    var out = input.slice();
    // Status, the favorite lists with it: one row of chips, one rule. The
    // struck ones leave theirs out. A list not loaded yet holds nothing.
    var on = [], off = [];
    function flag(v, test) { if (v > 0) on.push(test); else if (v < 0) off.push(test); }
    STATUS.forEach(function (f) { flag(st[f[0]], f[1]); });
    Object.keys(st.fav || {}).forEach(function (id) {
      var set = ctx.favLists && ctx.favLists[id];
      flag(st.fav[id], function (c) { return !!set && set.has(c.slug); });
    });
    if (on.length || off.length) out = out.filter(function (c) {
      function is(test) { return test(c); }
      return combine(st.statusMode, on.filter(is).length, on.length) && !off.some(is);
    });
    if (st.includeTeams.length) out = out.filter(function (c) { return st.includeTeams.indexOf(c.team) !== -1; });
    if (st.excludeTeams.length) out = out.filter(function (c) { return st.excludeTeams.indexOf(c.team) === -1; });
    if (st.includeTags.length) out = out.filter(function (c) {
      var ct = splitTags(c).map(titleCase);
      var n = st.includeTags.filter(function (t) { return ct.indexOf(t) !== -1; }).length;
      return combine(st.tagMode, n, st.includeTags.length);
    });
    if (st.excludeTags.length) out = out.filter(function (c) {
      var ct = splitTags(c).map(titleCase);
      return st.excludeTags.every(function (t) { return ct.indexOf(t) === -1; });
    });
    if (st.includeSources.length) out = out.filter(function (c) { return st.includeSources.indexOf(sourceOf(c)) !== -1; });
    if (st.excludeSources.length) out = out.filter(function (c) { return st.excludeSources.indexOf(sourceOf(c)) === -1; });
    // Creators: a page can credit several.
    if (st.includeCreators.length) out = out.filter(function (c) {
      var names = splitCreators(c.creator);
      return combine(st.creatorMode, st.includeCreators.filter(function (n) { return names.indexOf(n) !== -1; }).length, st.includeCreators.length);
    });
    if (st.excludeCreators.length) out = out.filter(function (c) {
      return !splitCreators(c.creator).some(function (n) { return st.excludeCreators.indexOf(n) !== -1; });
    });
    // Common Terms, and none of the left-out ones.
    if (st.includeTerms.length || st.excludeTerms.length) out = out.filter(function (c) {
      function has(t) { return hasTerm(c.ability, t); }
      return combine(st.termMode, st.includeTerms.filter(has).length, st.includeTerms.length) && !st.excludeTerms.some(has);
    });
    // sort ('relevance' keeps the order it was handed, best match first)
    var flip = st.dir === 'desc' ? -1 : 1;
    if (st.sort === 'name') out.sort(function (a, b) { return flip * cmpName(a, b); });
    else if (st.sort === 'ability') out.sort(function (a, b) {
      // Ties (and every blank ability) fall back to the name, A–Z.
      return flip * (String(a.ability || '').length - String(b.ability || '').length) || cmpName(a, b);
    });
    else if (st.sort === 'sao' && dep('saoCompare')) out.sort(function (a, b) { return flip * dep('saoCompare')(a, b); });
    else if (st.sort === 'page' || st.sort === 'relevance') { if (st.sort === 'page' && flip < 0) out.reverse(); }
    else if (st.sort === 'recent') {
      // The feed is oldest first. Without a position function every step
      // above was a filter, which keeps that order, so ascending is the
      // order as it stands and descending is it reversed.
      if (ctx.order) out.sort(function (a, b) { return flip * (ctx.order(a) - ctx.order(b)); });
      else if (flip < 0) out.reverse();
    }
    return out;
  }

  function mount(opts) {
    opts = opts || {};
    var bar = opts.bar, toggle = opts.toggle;
    var list = opts.list || [];
    var sourceOf = opts.sourceOf || function () { return null; };
    var cfg = config(opts);
    var DEFAULT_SORT = cfg.sort, DEFAULT_DIR = cfg.dir, DEFAULT_GROUP = cfg.group;
    var onChange = opts.onChange || function () {};
    var countList = list;

    var ctrl = { state: blankState(cfg) };
    // The reader's favorite lists (assets/favorites.js), {listId: Set}: each
    // list's saved characters plus every character on a script or
    // collection saved to it. null while loading and when logged out.
    var FAV_LISTS = null;

    var model = barModel(list, sourceOf, opts.sourceLabels);
    var ALL_CREATORS = model.creators;
    var html = barHTML(model, cfg, {
      favHeart: root.Favorites ? root.Favorites.heartSVG() : ''
    });

    // A server-drawn page already shows this same box, greyed out while the
    // characters load (cf-loading); writing the identical markup over it
    // moves nothing, and is what gives every control its listener.
    bar.innerHTML = html;
    bar.hidden = false;
    if (bar.classList) bar.classList.remove('cf-loading');
    if (bar.removeAttribute) bar.removeAttribute('aria-busy');

    // Mobile: the bar starts collapsed behind a "Filters" toggle (CSS hides
    // the bar below 640px unless .open is set; the button is display:none
    // on desktop, so this changes nothing there). wireToggle() is the same
    // listener, and a page that wired it before the data came (so the box
    // opens while it loads) marked the button so it is not wired twice.
    if (toggle) {
      toggle.hidden = false;
      wireToggle(toggle, bar);
    }

    function byId(id) { return bar.querySelector('#' + id); }
    function changed() { updateToggle(); onChange(); }

    // unset → include → exclude → unset, for teams, tags and sources alike.
    function cycle(btn, inc, exc, v) {
      var ii = inc.indexOf(v), ei = exc.indexOf(v);
      if (ii === -1 && ei === -1) {
        inc.push(v);
        btn.classList.add('active');
        btn.classList.remove('active-exclude');
      } else if (ii !== -1) {
        inc.splice(ii, 1);
        exc.push(v);
        btn.classList.remove('active');
        btn.classList.add('active-exclude');
      } else {
        exc.splice(ei, 1);
        btn.classList.remove('active-exclude');
      }
    }
    // Wire events
    bar.querySelectorAll('[data-team]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        cycle(btn, ctrl.state.includeTeams, ctrl.state.excludeTeams, btn.getAttribute('data-team'));
        changed();
      });
    });
    bar.querySelectorAll('[data-tag]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        cycle(btn, ctrl.state.includeTags, ctrl.state.excludeTags, btn.getAttribute('data-tag'));
        changed();
      });
    });
    bar.querySelectorAll('[data-source]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        cycle(btn, ctrl.state.includeSources, ctrl.state.excludeSources, btn.getAttribute('data-source'));
        changed();
      });
    });
    // ── Status chips ──
    // Status chips: off -> only these -> leave these out -> off.
    function paintFlag(btn, v) {
      btn.classList.toggle('active', v > 0);
      btn.classList.toggle('active-exclude', v < 0);
    }
    function wireFlag(id, key) {
      var btn = byId(id);
      if (btn) btn.addEventListener('click', function () {
        var v = ctrl.state[key];
        ctrl.state[key] = v === 0 ? 1 : v > 0 ? -1 : 0;
        paintFlag(btn, ctrl.state[key]);
        changed();
      });
      return btn;
    }
    var partialBtn = wireFlag('fc-partial', 'partial');
    var curataBtn = wireFlag('fc-curata', 'curata');
    var officialBtn = wireFlag('fc-official', 'official');
    // ── How the picked ones combine ── [select, state key, how many are on]
    var modes = [
      ['fc-tagmode', 'tagMode', function (st) { return st.includeTags.length; }],
      ['fc-statusmode', 'statusMode', function (st) {
        return STATUS.filter(function (f) { return st[f[0]] > 0; }).length +
          Object.keys(st.fav).filter(function (k) { return st.fav[k] > 0; }).length;
      }],
      ['fc-creatormode', 'creatorMode', function (st) { return st.includeCreators.length; }],
      ['fc-termmode', 'termMode', function (st) { return st.includeTerms.length; }]
    ].map(function (m) { return { el: byId(m[0]), key: m[1], on: m[2] }; }).filter(function (m) { return m.el; });
    modes.forEach(function (m) {
      m.el.addEventListener('change', function () {
        ctrl.state[m.key] = m.el.value;
        // Only moves the list when there is more than one to combine.
        if (m.on(ctrl.state) > 1) changed();
      });
    });
    function paintModes() { modes.forEach(function (m) { m.el.value = ctrl.state[m.key]; }); }
    // ── Favorite-list chips ──
    // Counted against the current list, so a collection-scoped view (or a
    // search) says how many of its characters are on each. Re-counted after
    // a heart is tapped anywhere on the page, through onChange. ?favorites=1
    // opens the page on Favorites; the account page links here that way.
    var favBox = byId('fc-favs');
    var favLoad = function () {};
    var favChips = null;
    if (favBox && root.Favorites && root.Favorites.listChips) {
      favChips = root.Favorites.listChips(favBox, {
        state: function () { return ctrl.state.fav; },
        load: function () {
          return root.Favorites.expanded().then(function (data) {
            if (!data) { FAV_LISTS = null; return null; }
            var cl = data.characterLists || { 0: data.characterSlugs || [] };
            FAV_LISTS = {};
            Object.keys(cl).forEach(function (id) { FAV_LISTS[id] = new Set(cl[id]); });
            return data;
          });
        },
        count: function (data, id) {
          var set = FAV_LISTS && FAV_LISTS[id];
          return set ? countList.filter(function (c) { return set.has(c.slug); }).length : 0;
        },
        onPick: changed
      });
      // Only re-draws the list when the list depends on the answer (a list
      // chip is set, or has just been cleared). Every heart on the cards
      // (assets/card-actions.js) calls this through onChange, and
      // re-drawing 1,500 cards for one of them would throw the reader back
      // to the top of the page.
      favLoad = function (quiet) {
        favChips.refresh(quiet).then(function (r) {
          var group = byId('fc-status-group');
          if (group && !partialBtn && !curataBtn && !officialBtn) group.hidden = !r.any;
          byId('fc-statusmode').hidden = bar.querySelectorAll('#fc-partial, #fc-curata, #fc-official, [data-fav-list]').length < 2;
          if (r.any && !r.active && /[?&]favorites=1(&|$)/.test(location.search) && !favLoad.opened &&
              favBox.querySelector('[data-fav-list="0"]')) {
            favLoad.opened = true;
            ctrl.state.fav[0] = 1;
            favChips.paint();
            r.active = true;
          }
          if (!quiet && (r.was || r.active)) changed();
          else updateToggle();
        });
      };
      favLoad();
      root.Favorites.onChange(function () { favLoad(); });
    }

    // ── Search box + drop-down + 3-state chips (creators, SAO) ──
    // Picking from the drop-down includes; the chip above then cycles
    // include -> exclude -> off. K names the state arrays (include{K}).
    // free: whatever is typed is offered first, so it can be picked too.
    function wireCombo(id, K, attr, all, label, noun, onQuery, onFocus, free) {
      var search = byId('fc-' + id + '-search'), drop = byId('fc-' + id + '-list'), selected = byId('fc-' + id + '-selected');
      if (!search || !drop || !selected) return function () {};
      var open = false;
      function inc() { return ctrl.state['include' + K]; }
      function exc() { return ctrl.state['exclude' + K]; }
      function matching() {
        var typed = search.value.trim(), q = typed.toLowerCase();
        function unpicked(v) { return inc().indexOf(v) === -1 && exc().indexOf(v) === -1; }
        var out = all.filter(function (v) { return unpicked(v) && (!q || v.toLowerCase().indexOf(q) !== -1); });
        if (free && q && unpicked(typed) && !all.some(function (v) { return v.toLowerCase() === q; })) out.unshift(typed);
        return out;
      }
      // The picked row is only redrawn when the picks change: rebuilt on the
      // box's blur, a chip was gone before the click on it could land.
      function render() {
        selected.innerHTML =
          inc().map(function (v) { return comboChipHTML(attr, v, 'active', label); }).join('') +
          exc().map(function (v) { return comboChipHTML(attr, v, 'active-exclude', label); }).join('');
        renderDrop();
      }
      function renderDrop() {
        var body = open ? comboListHTML(attr, matching(), search.value, label, noun) : '';
        drop.innerHTML = body;
        drop.hidden = !body;
        search.setAttribute('aria-expanded', body ? 'true' : 'false');
      }
      function setOpen(on) { if (open !== on) { open = on; renderDrop(); } }
      function pick(v) {
        var i = inc(), e = exc(), ii = i.indexOf(v), ei = e.indexOf(v);
        if (ii === -1 && ei === -1) i.push(v);
        else if (ii !== -1) { i.splice(ii, 1); e.push(v); }
        else e.splice(ei, 1);
        search.value = '';
        if (onQuery) onQuery('');
        render();
        changed();
      }
      // One listener for both rows: they are rebuilt on every keystroke.
      search.closest('.filter-group').addEventListener('click', function (e) {
        var btn = e.target.closest && e.target.closest('[' + attr + ']');
        if (!btn) return;
        var inDrop = drop.contains(btn);
        pick(btn.getAttribute(attr));
        if (inDrop) search.focus();
      });
      // Keep the focus in the box while an option is pressed, so blur does
      // not close the list before the click lands.
      drop.addEventListener('mousedown', function (e) { e.preventDefault(); });
      search.addEventListener('focus', function () { setOpen(true); if (onFocus) onFocus(render); });
      search.addEventListener('blur', function () { setOpen(false); });
      search.addEventListener('input', function () {
        if (onQuery) onQuery(search.value);
        open = document.activeElement === search;
        renderDrop();
      });
      search.addEventListener('keydown', function (e) {
        var opts = [].slice.call(drop.querySelectorAll('.cf-creator-opt'));
        var cur = opts.findIndex(function (o) { return o.classList.contains('on'); });
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          if (!opts.length) { setOpen(true); return; }
          e.preventDefault();
          var next = Math.max(0, Math.min(opts.length - 1, cur + (e.key === 'ArrowDown' ? 1 : -1)));
          if (cur !== -1) opts[cur].classList.remove('on');
          opts[next].classList.add('on');
          opts[next].scrollIntoView({ block: 'nearest' });
        } else if (e.key === 'Enter') {
          e.preventDefault();
          if (cur !== -1) pick(opts[cur].getAttribute(attr));
        } else if (e.key === 'Escape') {
          setOpen(false);
        }
      });
      render();
      return render;
    }
    var crSearch = byId('fc-creator-search'), termSearch = byId('fc-terms-search');
    var renderCreatorChips = wireCombo('creator', 'Creators', 'data-creator', ALL_CREATORS, creatorLabel, 'creator',
      function (q) { ctrl.state.creatorQuery = q; },
      // Account marks come from the live registry; redraw once it is in.
      function (render) {
        var C = dep('CreatorSymbols');
        if (C && C.load) C.load().then(function (r) { if (r) render(); });
      });
    var renderTermChips = wireCombo('terms', 'Terms', 'data-term', model.terms, esc, 'term', null, null, true);

    var sortSel = byId('fc-sort'), groupSel = byId('fc-group'), dirSel = byId('fc-dir');
    sortSel.addEventListener('change', function (e) {
      ctrl.state.sort = e.target.value;
      ctrl.state.dir = NATURAL_DIR[ctrl.state.sort] || 'asc';
      dirSel.value = ctrl.state.dir;
      dirSel.disabled = ctrl.state.sort === 'relevance';
      changed();
    });
    dirSel.addEventListener('change', function (e) { ctrl.state.dir = e.target.value; changed(); });
    if (groupSel) groupSel.addEventListener('change', function (e) { ctrl.state.group = e.target.value; changed(); });
    ctrl.reset = function () {
      ctrl.state = blankState(cfg);
      bar.querySelectorAll('.filter-chip').forEach(function (b) { b.classList.remove('active', 'active-exclude'); });
      if (crSearch) crSearch.value = '';
      if (termSearch) termSearch.value = '';
      paintModes();
      renderCreatorChips();
      renderTermChips();
      sortSel.value = DEFAULT_SORT;
      dirSel.value = DEFAULT_DIR;
      dirSel.disabled = DEFAULT_SORT === 'relevance';
      if (groupSel) groupSel.value = DEFAULT_GROUP;
      changed();
    };
    byId('fc-reset').addEventListener('click', ctrl.reset);
    // Put back a state saved earlier (the /search page keeps it in the
    // history entry, so Back and a reload find the filters as they were).
    // Only keys a blank state has, of the same kind; the caller redraws.
    ctrl.restore = function (saved) {
      var st = ctrl.state = blankState(cfg);
      Object.keys(st).forEach(function (k) {
        if (saved && saved[k] != null && typeof saved[k] === typeof st[k]) st[k] = saved[k];
      });
      [['data-team', 'Teams'], ['data-tag', 'Tags'], ['data-source', 'Sources']].forEach(function (p) {
        bar.querySelectorAll('[' + p[0] + ']').forEach(function (b) {
          var v = b.getAttribute(p[0]);
          b.classList.toggle('active', st['include' + p[1]].indexOf(v) !== -1);
          b.classList.toggle('active-exclude', st['exclude' + p[1]].indexOf(v) !== -1);
        });
      });
      if (partialBtn) paintFlag(partialBtn, st.partial);
      if (curataBtn) paintFlag(curataBtn, st.curata);
      if (officialBtn) paintFlag(officialBtn, st.official);
      paintModes();
      if (favChips) favChips.paint();
      if (crSearch) crSearch.value = st.creatorQuery;
      renderCreatorChips();
      renderTermChips();
      sortSel.value = st.sort;
      dirSel.value = st.dir;
      dirSel.disabled = st.sort === 'relevance';
      if (groupSel) groupSel.value = st.group;
      updateToggle();
    };

    // Every team, tag, source and status chip struck out at the same time.
    ctrl.allStruck = function () {
      var chips = bar.querySelectorAll('[data-team], [data-tag], [data-source], #fc-partial, #fc-curata, #fc-official');
      return chips.length > 1 && Array.prototype.every.call(chips, function (b) { return b.classList.contains('active-exclude'); });
    };
    ctrl.activeCount = function () {
      var st = ctrl.state;
      return st.includeTeams.length + st.excludeTeams.length +
        st.includeTags.length + st.excludeTags.length +
        st.includeSources.length + st.excludeSources.length +
        st.includeCreators.length + st.excludeCreators.length +
        st.includeTerms.length + st.excludeTerms.length +
        (st.partial ? 1 : 0) + (st.curata ? 1 : 0) + (st.official ? 1 : 0) +
        Object.keys(st.fav || {}).filter(function (k) { return st.fav[k]; }).length;
    };
    function updateToggle() {
      if (!toggle) return;
      var n = ctrl.activeCount();
      toggle.innerHTML = esc(opts.label || 'Filters') + (n ? ' (' + n + ')' : '') +
        ' <span class="filter-toggle-arrow">&#9662;</span>';
    }

    ctrl.apply = function (input) {
      return applyState(input, ctrl.state, { sourceOf: sourceOf, favLists: FAV_LISTS, order: opts.order });
    };

    // Re-count the status chips against another list (the search page's
    // current results). The chips stay put even at zero, so they do not
    // jump around while somebody types.
    ctrl.counts = function (next) {
      countList = next;
      if (partialBtn) partialBtn.textContent = 'Partial (' + next.filter(partialOf).length + ')';
      if (curataBtn) curataBtn.textContent = 'Curata (' + next.filter(curataOf).length + ')';
      if (officialBtn) officialBtn.textContent = 'Official (' + next.filter(function (c) { return !!c.official; }).length + ')';
      if (favChips && FAV_LISTS) favLoad(true);
    };

    updateToggle();
    return ctrl;
  }

  /* Which script or collection a character belongs to, for "Group: By script
     or collection": {key, name, href} or null. The same order the Worker
     files a character's address in (characterQualifier()), so the section a
     card lands in is the set its URL is under:
       1. a collection named in its "Appears in" (id, slug, display name or a
          match term, ignoring case and punctuation),
       2. a script named there,
       3. the set named there even when this wiki has no page for it,
       4. a collection that lists it by hand (appearsInFrom, or include[]),
       5. a script whose roster lists it.
     A character in several is filed under the first, so it appears once. */
  function makeSetOf(collections, scripts) {
    var colls = (collections || []).filter(function (c) { return c && !c.standalone; });
    var scs = scripts || [];
    function collRef(c) { return { key: 'c:' + (c.id || c.slug), name: c.displayName || c.slug, href: 'collection/' + encURI(c.id || c.slug) }; }
    function scriptRef(s) { return { key: 's:' + s.slug, name: s.name || s.slug, href: 's/' + encURI(s.slug) }; }
    // Keyed by set names people typed: no prototype, or a set called
    // "Constructor" would find Object's own and never be registered.
    var collByKey = Object.create(null), scriptByKey = Object.create(null),
      collById = Object.create(null), scriptBySlug = Object.create(null);
    colls.forEach(function (c) {
      [c.id, c.slug, c.displayName].concat(c.match || []).forEach(function (k) {
        k = norm(k); if (k && !collByKey[k]) collByKey[k] = c;
      });
      if (c.id) collById[c.id] = c;
    });
    scs.forEach(function (s) {
      [s.name, s.slug].forEach(function (k) { k = norm(k); if (k && !scriptByKey[k]) scriptByKey[k] = s; });
      (s.characters || []).forEach(function (sl) { if (!scriptBySlug[sl]) scriptBySlug[sl] = s; });
    });
    return function (c) {
      var segs = String(c.appearsIn || '').split(',').map(function (x) { return x.trim(); }).filter(Boolean);
      var i, hit;
      for (i = 0; i < segs.length; i++) {
        hit = collByKey[norm(segs[i])];
        if (hit && (hit.exclude || []).indexOf(c.slug) === -1) return collRef(hit);
      }
      for (i = 0; i < segs.length; i++) { hit = scriptByKey[norm(segs[i])]; if (hit) return scriptRef(hit); }
      if (segs.length) return { key: 't:' + setNameKey(segs[0]), name: segs[0], href: '' };
      var from = (c.appearsInFrom || [])[0];
      if (from && collById[from.id]) return collRef(collById[from.id]);
      if (from && from.name) return { key: 'c:' + (from.id || setNameKey(from.name)), name: from.name, href: from.id ? 'collection/' + encURI(from.id) : '' };
      for (i = 0; i < colls.length; i++) {
        if ((colls[i].include || []).indexOf(c.slug) !== -1 && (colls[i].exclude || []).indexOf(c.slug) === -1) return collRef(colls[i]);
      }
      hit = scriptBySlug[c.slug];
      return hit ? scriptRef(hit) : null;
    };
  }

  // One heading per group of sections: a name, linked when it has a page.
  function bucketSections(list, keyOf, groups, emptyLabel) {
    var by = Object.create(null), keys = [], none = [];   // keyed by names; see makeSetOf
    list.forEach(function (c) {
      var k = keyOf(c);
      if (!k) { none.push(c); return; }
      if (!by[k.key]) { by[k.key] = { name: k.name, href: k.href, items: [] }; keys.push(k.key); }
      by[k.key].items.push(c);
    });
    keys.sort(function (a, b) { return String(by[a].name).localeCompare(String(by[b].name), undefined, { sensitivity: 'base' }); });
    var secs = keys.map(function (k) { return by[k]; });
    if (none.length) secs.push({ name: '', items: none });
    return secs.map(function (sec, i) {
      groups.push({ selector: '.char-grid[data-group="g' + i + '"]', items: sec.items });
      var head = !sec.name ? emptyLabel
        : sec.href ? '<a href="' + esc(sec.href) + '" class="team-header-link">' + esc(sec.name) + '</a>'
        : esc(sec.name);
      return '<section class="type-section cf-author-sec"><h2 class="type-header">' + head +
        ' <span class="coll-team-count">(' + sec.items.length + ')</span></h2><div class="type-rule"></div>' +
        '<div class="char-grid" data-group="g' + i + '"></div></section>';
    }).join('');
  }

  /* A filtered list laid out the way `group` says: {html, groups}, where
     `groups` is what viewport.js's mountCardBatches() takes. Each section
     keeps the order the list arrived in, so the sort runs inside it.

     By author, a character credited to several people ("Taiyi, Saki") is
     filed under the FIRST name only: one card per character, and the count
     still adds up to the list. Authors run A–Z, uncredited pages last. */
  function sections(list, group, setOf) {
    var groups = [], html;
    if (group === 'none') {
      groups.push({ selector: '.char-grid[data-group="all"]', items: list });
      return { html: '<section class="type-section" id="all"><div class="char-grid" data-group="all"></div></section>', groups: groups };
    }
    if (group === 'author') {
      var html2 = bucketSections(list, function (c) {
        var first = splitCreators(c.creator)[0];
        return first ? { key: first.toLowerCase(), name: first, href: 'author?a=' + encURI(first) } : null;
      }, groups, 'No creator listed');
      return { html: html2, groups: groups };
    }
    if (group === 'set' && setOf) {
      return { html: bucketSections(list, setOf, groups, 'Not in a script or collection'), groups: groups };
    }
    html = TEAMS.map(function (t) {
      // A row with a blank or unknown team is counted like any other, so it
      // is drawn with Other, as card-filters.js and renderRosterCards() do.
      var chars = list.filter(function (c) {
        return (Object.prototype.hasOwnProperty.call(TEAM_LABEL, c.team) ? c.team : 'other') === t[0];
      });
      if (!chars.length) return '';
      groups.push({ selector: '.char-grid[data-group="' + t[0] + '"]', items: chars });
      return '<section class="type-section" id="' + t[0] + '"><h2 class="type-header"><a href="team?t=' + t[0] + '" class="team-header-link">' + t[1] + '</a></h2><div class="type-rule"></div><div class="char-grid" data-group="' + t[0] + '"></div></section>';
    }).join('');
    return { html: html, groups: groups };
  }

  /* The mobile "Filters" button opens and closes the box. Wired once: a
     server-drawn page wires it before the characters arrive (so the box can
     be opened, greyed out, while they load) and mount() then leaves it be. */
  function wireToggle(toggle, bar) {
    if (!toggle || !bar || toggle.getAttribute('data-cf-wired')) return;
    toggle.setAttribute('data-cf-wired', '1');
    toggle.addEventListener('click', function () {
      var open = bar.classList.toggle('open');
      toggle.classList.toggle('open', open);
      toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    });
  }

  /* The "Show more" button under a grid, in the words viewport.js gives it:
     a section that has started counts what is left, one that has not says
     how many it holds. */
  function loadMoreLabel(total, at, started) {
    return started ? 'Show more (' + (total - at) + ' remaining)' : 'Show ' + total + ' characters';
  }

  /* A laid-out list ({html, groups} from sections(), or any markup with
     empty `<div class="char-grid" data-group="…"></div>` grids) with the
     first screen drawn in: the first group's first `size` cards, and under
     every grid the spacer and the "Show more" button that
     window.mountCardBatches() would put there. This is the markup the
     browser holds after mounting the same list, so a server-drawn page and a
     browser-drawn one are the same page; viewport.js adopts it as it stands.
     data-total is how many cards each grid will hold, which lets the page
     reserve their height before the data arrives. A group's `tail` (the
     team page's "+ Add a…" card) follows its last card. */
  function batchedHTML(laid, renderCard, o) {
    o = o || {};
    var size = o.size || 48, html = laid.html;
    laid.groups.forEach(function (g, i) {
      var key = (g.selector.match(/data-group="([^"]*)"/) || [])[1];
      var empty = '<div class="char-grid" data-group="' + key + '"></div>';
      var n = g.items.length, at = i === 0 ? Math.min(size, n) : 0;
      var cards = g.items.slice(0, at).map(function (c) { return renderCard(c); }).join('');
      if (at === n && g.tail) cards += g.tail;
      var done = at === n;
      var block = '<div class="char-grid" data-group="' + key + '" data-total="' + n + '"' +
        (g.tail ? ' data-tail="1"' : '') + '>' + cards + '</div>' +
        '<div class="card-spacer" aria-hidden="true"></div>' +
        '<button type="button" class="card-load-more"' + (done && i === 0 ? ' hidden' : '') + '>' +
        loadMoreLabel(n, at, i === 0) + '</button>';
      html = html.replace(empty, function () { return block; });
    });
    return html;
  }

  /* What a layout is, in one string: which grids, in what order. The
     browser compares its own against the one the server printed before
     adopting the server's cards rather than drawing its own; how many each
     grid holds may have moved on since, and viewport.js checks the cards
     themselves. */
  function layoutSig(groups) {
    return groups.map(function (g) { return g.selector; }).join('|');
  }

  /* The team and tag pages: every card in one grid, in feed order, and an
     optional last card (the team page's "+ Add a…"). */
  function singleGrid(items, tail) {
    return {
      html: '<div class="type-section"><div class="char-grid" data-group="list"></div></div>',
      groups: [{ selector: '.char-grid[data-group="list"]', items: items, tail: tail || '' }]
    };
  }

  var api = {
    mount: mount, card: card, thumb: thumb, makeSourceOf: makeSourceOf, makeSetOf: makeSetOf, sections: sections,
    inCollection: inCollection, norm: norm, encURI: encURI, TEAMS: TEAMS, TEAM_LABEL: TEAM_LABEL, GOOD: GOOD,
    // Shared with the Worker's first-screen render (worker/list-pages.js).
    init: init, config: config, blankState: blankState, applyState: applyState,
    barModel: barModel, barHTML: barHTML, creatorListHTML: creatorListHTML,
    batchedHTML: batchedHTML, layoutSig: layoutSig, singleGrid: singleGrid, loadMoreLabel: loadMoreLabel,
    wireToggle: wireToggle, splitTags: splitTags, titleCase: titleCase, hasTerm: hasTerm, combine: combine, modeHTML: modeHTML, COMMON_TERMS: COMMON_TERMS
  };
  if (typeof window !== 'undefined') window.CharFilters = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
