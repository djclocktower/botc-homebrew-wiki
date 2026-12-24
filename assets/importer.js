/* assets/importer.js — the rules behind /mass-upload, the one importer.

   Both sources are read by the Worker into ONE shape (buildBundle in
   worker/bloodstar.js): a Bloodstar link through GET /api/bloodstar, a script
   JSON (file or paste) through POST /api/bloodstar. So there is one list of
   characters, one official-character test, and one set of rules for what each
   becomes — this file. The page (mass-upload.html) owns the form and the
   network; nothing here touches either, so the tests run it in a vm.

   The rules, in short:
   - An exact official character (name AND ability) never becomes a page: it
     stays on the roster as off-{id}. Same as /api/character's guard.
   - A character whose name matches one of YOUR pages updates that page
     (merge(): mechanics from the source, everything else the page's), unless
     the person switches the row to "New page" — but only when it is the same
     character: the same ability, or a page filed under the set being
     imported. A different character of the same name is a new page, with
     "Update my page" offered and not chosen. Shown in the table before
     anything is written, never decided silently.
   - A character already on the wiki under somebody else (same name AND same
     ability) is not copied: the script points at that page. A script full of
     other people's characters would otherwise make a second page of each,
     credited to whoever is importing.
   - Everything else is a new page.
   - A jinx is written onto whichever end gets a page here; two official
     ends become the script's own rule (jinxEdits.add). */
(function (root) {
  'use strict';

  var TEAMS = ['townsfolk', 'outsider', 'minion', 'demon', 'traveller', 'fabled', 'loric', 'other'];
  // The credits Fabled the Script Builder adds to its exports is the site
  // signing the script, not a character — never imported.
  var CREDITS_ID = 'botchomebrewwiki';
  var ART_CREDIT = /\bart(work)?\b|\bicons?\b|\bimage\b|\bill?ustrat/i;

  // What the source replaces on a page that exists, what it replaces only when
  // it carries one, and what it only fills when the page has none.
  var MECHANICS = ['name', 'team', 'ability', 'firstNight', 'firstNightReminder',
    'otherNight', 'otherNightReminder', 'reminders', 'remindersGlobal', 'setup',
    'special', 'jinxes'];
  var IF_PRESENT = ['quote', 'edition', 'customJson'];
  var FILL_EMPTY = ['lede', 'summaryBullets', 'howToRun', 'callout', 'examples',
    'tips', 'iconBy', 'customBoxes'];

  // The ability as words, the same fold as OfficialRoles.abilityKey: "&" is
  // "and", punctuation and case are noise, numbers are not.
  function abilityKey(s) {
    return String(s || '').toLowerCase().replace(/&/g, ' and ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  }
  function key(s) {
    return String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
      .replace(/[^a-z0-9]/g, '');
  }
  // The same for telling two names apart: a name with no Latin letters is its
  // own letters, not nothing (太一 and 守卫 used to be one character).
  function nameKey(s) {
    return key(s) || String(s || '').toLowerCase().normalize('NFC').replace(/[^\p{L}\p{N}]/gu, '');
  }
  /* Every lookup table here is keyed by a name somebody typed, so none has a
     prototype: on a plain {} a character called Constructor finds Object's. */
  function table() { return Object.create(null); }
  // Rows by id, then by name, in file order: an id always beats a name.
  // `src` is the id the file wrote, which two rows share when the reader had
  // to give the second one an id of its own.
  function rowIndex(rows, fields) {
    var out = table();
    (fields || ['id', 'src', 'name']).forEach(function (f) {
      rows.forEach(function (r) {
        var v = f === 'src' ? r.entry && r.entry.raw && r.entry.raw.id : r[f];
        var k = nameKey(v == null ? '' : v);
        if (!k) return;
        if (!out[k]) out[k] = [];
        if (out[k].indexOf(r) === -1) out[k].push(r);
      });
    });
    return out;
  }
  // The rows a list of ids or names stands for. One written twice means two
  // characters that share it, in file order.
  function picker(index) {
    var used = table();
    return function (ref) {
      var k = nameKey(ref), list = index[k] || [];
      used[k] = (used[k] || 0) + 1;
      return list[used[k] - 1] || null;
    };
  }
  function clean(list) {
    return (Array.isArray(list) ? list : []).map(function (x) { return String(x || '').trim(); })
      .filter(Boolean);
  }
  function empty(v) {
    if (Array.isArray(v)) return !v.length;
    return v == null || String(v).trim() === '';
  }
  function tagList(v) {
    return String(v || '').split(',').map(function (t) { return t.trim(); }).filter(Boolean);
  }
  function addTagList(have, add) {
    var out = have.slice();
    add.forEach(function (t) {
      if (!out.some(function (x) { return x.toLowerCase() === t.toLowerCase(); })) out.push(t);
    });
    return out;
  }

  /* /api/account's characters -> {nameKey: [identity]}, oldest first: the
     order the first import made them in, so a re-import lands on the same
     pages in the same order. */
  function ownIndex(list) {
    var rows = (Array.isArray(list) ? list : []).filter(function (c) { return c && c.slug; });
    rows.sort(function (a, b) {
      var x = String(a.created_at || ''), y = String(b.created_at || '');
      return x < y ? -1 : x > y ? 1 : (String(a.slug) < String(b.slug) ? -1 : 1);
    });
    var out = table();
    rows.forEach(function (c) {
      var k = nameKey(c.name);
      if (k) (out[k] = out[k] || []).push(String(c.slug));
    });
    return out;
  }

  /* /api/account's characters -> {identity: {ability, appearsIn}}, from the
     data it sends for drafts. Published pages are read off the grid feed. */
  function ownInfo(list) {
    var out = table();
    (Array.isArray(list) ? list : []).forEach(function (c) {
      if (!c || !c.slug || !c.data) return;
      var d = c.data;
      if (typeof d === 'string') { try { d = JSON.parse(d); } catch (e) { return; } }
      if (d && typeof d === 'object') out[c.slug] = { ability: d.ability || '', appearsIn: d.appearsIn || '' };
    });
    return out;
  }

  /* The wiki's own pages by name (the grid feed's rows), for spotting a
     character that is already here and for naming a jinx's other end. */
  function wikiIndex(list) {
    var out = table();
    (Array.isArray(list) ? list : []).forEach(function (c) {
      var k = c && nameKey(c.name);
      if (k && c.slug) (out[k] = out[k] || []).push(c);
    });
    return out;
  }

  /* One row per character in the source. `kind` is official | update |
     existing | new; `include` is the tick in the table; `target` the page an
     update lands on, or the page an existing character points at. `wiki` is
     wikiIndex() of the published pages. */
  function plan(bundle, own, wiki, ownMeta) {
    var used = table();
    var setKey = nameKey((bundle.meta || {}).name);
    var bySlug = table();
    Object.keys(wiki || {}).forEach(function (k) {
      (wiki[k] || []).forEach(function (c) { if (c && c.slug) bySlug[c.slug] = c; });
    });
    // Is this page of yours the same character as the source's entry? A name
    // alone is not enough: an Outsider called Gremlin in one set and a
    // friend's Gremlin in another are two characters, and updating the first
    // with the second overwrote it. Same ability, or filed under the set being
    // imported, is a re-import; a page nothing is known about counts as one.
    function sameChar(slug, e) {
      var info = (ownMeta && ownMeta[slug]) || bySlug[slug];
      if (!info) return true;
      if (abilityKey(info.ability) === abilityKey(e.ability)) return true;
      return !!setKey && nameKey(info.appearsIn) === setKey;
    }
    return (bundle.characters || []).filter(function (e) {
      return key(e.id) !== CREDITS_ID;
    }).map(function (e) {
      var row = { id: e.id, name: e.name, team: e.team, entry: e, include: true, kind: 'new', target: '', note: '' };
      var match = e.official && e.official.match;
      if (e.bare || match === 'exact') { row.kind = 'official'; return row; }
      if (!String(e.ability || '').trim()) { row.include = false; row.note = 'no ability'; }
      if (match === 'named') row.note = 'shares an official name';
      var mine = ((own && own[nameKey(e.name)]) || []).filter(function (s) { return !used[s]; });
      var alike = mine.filter(function (s) { return sameChar(s, e); });
      if (alike.length) {
        row.kind = 'update'; row.target = alike[0]; used[alike[0]] = 1;
      } else if (mine.length) {
        // Offered, never chosen: the row stays a new page unless switched.
        row.base = 'update'; row.target = mine[0];
        row.note = (row.note ? row.note + '; ' : '') + 'you have a different ' + e.name;
      }
      if (row.kind === 'new' && wiki && row.include) {
        var ab = abilityKey(e.ability);
        var same = (wiki[nameKey(e.name)] || []).filter(function (c) {
          return !used[c.slug] && abilityKey(c.ability) === ab;
        });
        if (same.length) {
          row.kind = 'existing'; row.base = ''; row.target = same[0].slug; used[same[0].slug] = 1;
          row.note = 'already on the wiki' + (same[0].creator ? ' by ' + same[0].creator : '');
        }
      }
      return row;
    });
  }

  /* What the source says about one character, as wiki fields. Where the
     almanac's sections go is the person's choice (defaults in brackets):
       opts.flavour   [quote] | lede | skip
       opts.overview  [lede-bullets] | bullets | howto | skip
       opts.tips      [tips] | callout | skip
     An attribution that credits the art fills "Icon by", any other becomes a
     Credit box. */
  function character(e, opts, tags) {
    opts = opts || {};
    var overview = clean(e.overview);
    var lede = '', bullets = [], howExtra = [];
    var ov = opts.overview || 'lede-bullets';
    if (ov === 'lede-bullets') { lede = overview[0] || ''; bullets = overview.slice(1); }
    else if (ov === 'bullets') bullets = overview;
    else if (ov === 'howto') howExtra = overview;
    var flavour = String(e.flavour || '').trim().replace(/^["'“]|["'”]$/g, '');
    var quote = '';
    if (!opts.flavour || opts.flavour === 'quote') quote = flavour;
    else if (opts.flavour === 'lede' && flavour) lede = flavour;
    var tipMode = opts.tips || 'tips';
    var iconBy = '', boxes = [];
    if (e.attribution) {
      if (ART_CREDIT.test(e.attribution)) iconBy = e.attribution;
      else boxes.push({ title: 'Credit', content: e.attribution });
    }
    var c = {
      name: String(e.name || ''),
      team: TEAMS.indexOf(e.team) === -1 ? 'townsfolk' : e.team,
      ability: String(e.ability || ''),
      quote: quote,
      lede: lede,
      summaryBullets: bullets,
      howToRun: howExtra.concat(clean(e.howToRun)),
      examples: clean(e.examples),
      tips: tipMode === 'tips' ? clean(e.tips) : [],
      callout: tipMode === 'callout' ? clean(e.tips).join(' ') : '',
      iconBy: iconBy,
      customBoxes: boxes,
      edition: String(e.edition || ''),
      firstNight: Number(e.firstNight) || 0,
      firstNightReminder: String(e.firstNightReminder || ''),
      otherNight: Number(e.otherNight) || 0,
      otherNightReminder: String(e.otherNightReminder || ''),
      reminders: clean(e.reminders),
      remindersGlobal: clean(e.remindersGlobal),
      setup: !!e.setup,
      special: Array.isArray(e.special) ? e.special : [],
      jinxes: [],
      tags: (tags || []).join(', ')
    };
    if (opts.keepJson && e.raw) {
      c.customJson = JSON.stringify([opts.meta || { id: '_meta', name: '' }, e.raw]);
    }
    return c;
  }

  /* merge(page, c, opts) -> the object to POST to /api/character.
     page: the /api/page answer for the page being updated, or null for a new
     one. A page that exists keeps everything the source does not own: tags
     (the import's are added), the art slots, the token, who may edit it and
     whether it is published. */
  function merge(page, c, opts) {
    opts = opts || {};
    var data = page && page.data && typeof page.data === 'object' ? page.data : null;
    if (!data) {
      var fresh = Object.assign({}, c, {
        creator: opts.creator || '',
        appearsIn: opts.appearsIn || '',
        status: opts.status === 'draft' ? 'draft' : 'published'
      });
      if (opts.publicEdit) fresh.publicEdit = opts.publicEdit;
      return fresh;
    }
    var out = Object.assign({}, data);
    MECHANICS.forEach(function (k) { if (Object.prototype.hasOwnProperty.call(c, k)) out[k] = c[k]; });
    IF_PRESENT.forEach(function (k) { if (c[k]) out[k] = c[k]; });
    FILL_EMPTY.forEach(function (k) { if (empty(out[k]) && !empty(c[k])) out[k] = c[k]; });
    var add = tagList(c.tags);
    if (add.length) out.tags = addTagList(tagList(out.tags), add).join(', ');
    if (opts.creator) out.creator = opts.creator;
    if (opts.appearsIn) out.appearsIn = opts.appearsIn;
    out.status = page.status === 'draft' ? 'draft' : 'published';
    if (page.updatedAt) out.baseUpdatedAt = page.updatedAt;
    delete out.appearsInFrom;   // derived on read, never stored
    return out;
  }

  /* Which art slots the source may write: all of them on a new page; on one
     that exists, only the empty ones unless "Replace the art" is ticked. */
  function artPlan(page, replace) {
    var d = page && page.data;
    var has = function (rel, abs) { return !!(d && (d[rel] || d[abs])); };
    return {
      main: !d || !!replace || !has('art', 'image'),
      alt: !d || !!replace || !has('artAlt', 'imageAlt'),
      alt2: !d || !!replace || !has('artAlt2', 'imageAlt2')
    };
  }

  /* `one(item)` for every item, `lanes` at a time, started in order. The first
     failure stops anything new; it is thrown once what was running has ended. */
  function pool(items, lanes, one) {
    var next = 0, failed = null, running = [];
    function lane() {
      if (failed || next >= items.length) return null;
      var item = items[next++];
      return Promise.resolve().then(function () { return one(item); })
        .then(lane, function (e) { failed = failed || { error: e }; });
    }
    while (running.length < lanes) running.push(lane());
    return Promise.all(running).then(function () { if (failed) throw failed.error; });
  }

  /* An identity (row.slug) for every row, and each added to `claimed`.
     `ask(row, avoid)` is the wiki's answer. All are asked at once, then handed
     out in file order; an answer an earlier row has just taken is asked again,
     so each row gets what it would have got one at a time. */
  function settle(rows, claimed, lanes, ask) {
    var known = claimed.slice(), offers = [];
    return pool(rows.map(function (r, i) { return i; }), lanes, function (i) {
      return ask(rows[i], known).then(function (s) { offers[i] = s; });
    }).then(function () {
      return rows.reduce(function (before, r, i) {
        return before.then(function () {
          return claimed.indexOf(offers[i]) === -1 ? offers[i] : ask(r, claimed);
        }).then(function (s) { r.slug = s; claimed.push(s); });
      }, Promise.resolve());
    });
  }

  /* What two characters must not share while both are being written. The name,
     less any number: their addresses come off one ladder (foo, foo-2), and
     three saves racing up it leave one with no address. And the identity, less
     an art suffix: "imp-alt" and "imp" would draw one file, and the wiki only
     refuses the second once the first is saved. */
  function turnKeys(row) {
    var name = key(row.name).slice(0, 40), slug = String(row.slug || '');
    return ['n ' + (name.replace(/\d+$/, '') || name || slug), 's ' + slug.replace(/-(alt2?|token|alm)$/, '')];
  }

  /* `write(row)` for every row, `lanes` at a time, rows that share a turnKey
     one after the other in file order. */
  function writeAll(rows, lanes, write) {
    var last = table();
    return pool(rows, lanes, function (r) {
      var keys = turnKeys(r);
      var job = Promise.all(keys.map(function (k) { return last[k]; })).then(function () { return write(r); });
      var over = job.catch(function () {});
      keys.forEach(function (k) { last[k] = over; });
      return job;
    });
  }

  // A row this import writes a page for, and its identity once settled.
  function pageSlug(row) {
    return row && row.include && (row.kind === 'new' || row.kind === 'update') ? (row.slug || '') : '';
  }
  // Any page on this wiki a row stands for: one this import writes, or one
  // already here that the import only points at.
  function wikiSlug(row) {
    if (row && row.include && row.kind === 'existing') return row.target;
    return pageSlug(row);
  }
  // What a row puts on a script roster: its page, or off-{id} for an official.
  function rosterSlug(row) {
    if (!row || !row.include) return '';
    if (row.kind === 'official') {
      var o = row.entry.official || {};
      return o.slug || (o.id ? 'off-' + key(o.id) : '');
    }
    return wikiSlug(row);
  }
  function roster(rows, destination) {
    return rows.map(rosterSlug).filter(function (s, i, all) {
      return s && all.indexOf(s) === i && !(destination === 'collection' && s.indexOf('off-') === 0);
    });
  }

  /* Every jinx in the source, from either shape: Bloodstar's pair entries
     (bundle.jinxes, {a, b, text} by name) and the official schema's list on
     each character ({id, reason}). `officialNames` is {key: name} for the
     official roster, so a jinx with an official character outside the source
     is named properly.

     `wiki` is wikiIndex(): a jinx with a character outside the source is
     pointed at its page when exactly one page here has that name.

     -> {byOwner: {identity: [jinx]}, scriptAdds: [{a, b, text}],
         dropped: [label], byName: [label]} — byName are jinxes whose other end
     is neither in the source, official, nor one page here: stored by name,
     which more than one page (or none) may answer to. A jinx between a page
     that is already here and a character with no page of its own is left to
     the page that is already here. */
  // "matsuraid_hblreleased" -> "Matsuraid": an export's id is the name plus
  // the project it came from.
  function refName(ref) {
    var n = String(ref || '').replace(/_.*$/, '').replace(/[-_]+/g, ' ').trim();
    return n ? n.charAt(0).toUpperCase() + n.slice(1) : String(ref || '');
  }
  function jinxes(bundle, rows, destination, officialNames, wiki) {
    officialNames = officialNames || table();
    wiki = wiki || table();
    var out = { byOwner: table(), scriptAdds: [], dropped: [], byName: [] };
    var index = rowIndex(rows);
    var find = function (ref) { return (index[nameKey(ref)] || [])[0] || null; };
    var pairs = [], seen = table();
    // An end is its row, or the name it goes by when it has none.
    function end(row, ref) { return row ? '#' + rows.indexOf(row) : nameKey(ref) || String(ref); }
    function push(a, aRef, bRef, text) {
      var b = find(bRef);
      var pk = [end(a, aRef), end(b, bRef)].sort().join('|');
      if (!text || seen[pk]) return;
      seen[pk] = 1;
      pairs.push({ a: a, aRef: aRef, b: b, bRef: bRef, text: text });
    }
    (bundle.jinxes || []).forEach(function (j) { push(find(j.a), j.a, j.b, String(j.text || '')); });
    rows.forEach(function (r) {
      (Array.isArray(r.entry.jinxes) ? r.entry.jinxes : []).forEach(function (j) {
        if (j) push(r, r.name, String(j.id || j.name || ''), String(j.reason || j.text || ''));
      });
    });

    pairs.forEach(function (p) {
      var label = (p.a ? p.a.name : p.aRef) + ' / ' + (p.b ? p.b.name : p.bRef);
      var aPage = pageSlug(p.a), bPage = pageSlug(p.b);
      if (aPage || bPage) {
        var other = aPage ? p.b : p.a, ref = aPage ? p.bRef : p.aRef;
        var official = officialNames[nameKey(ref)];
        var jx = { name: other ? other.name : (official || refName(ref)), text: p.text };
        var oid = String(ref || '').toLowerCase();
        var here = !other && !official ? (wiki[nameKey(jx.name)] || []) : [];
        if (wikiSlug(other)) jx.slug = wikiSlug(other);
        else if (other && other.kind === 'official' && other.entry.official) jx.id = other.entry.official.id;
        else if (here.length === 1) jx.slug = here[0].slug;
        else if (/^[a-z0-9_-]{1,80}$/.test(oid)) jx.id = oid;
        if (!jx.slug && !(other && other.kind === 'official') && !official) {
          out.byName.push(label + (here.length ? ' (' + here.length + ' pages have that name)' : ' (no page here by that name)'));
        }
        var owner = aPage || bPage;
        (out.byOwner[owner] = out.byOwner[owner] || []).push(jx);
        return;
      }
      // Already here: the page that is already here carries its own jinxes.
      if ((p.a && p.a.kind === 'existing') || (p.b && p.b.kind === 'existing')) return;
      var a = rosterSlug(p.a), b = rosterSlug(p.b);
      if (a && b && destination === 'script') out.scriptAdds.push({ a: a, b: b, text: p.text });
      else out.dropped.push(label);
    });
    return out;
  }

  /* A script JSON's own night order: _meta.firstNight / otherNight, lists of
     ids with dusk, minioninfo, demoninfo and dawn among them. It becomes the
     script's arranged nightOrder (the steps as '@dusk' and so on), and it
     settles a second thing: a character listed there that carries no number
     of its own does wake, so the wiki needs a number for it, or it drops out
     of every night order (only a number above 0 puts a character on one). It
     gets one between its listed neighbours' numbers. `known` is {key: {
     firstNight, otherNight}} for the official characters and the steps
     (assets/night-order.json).
     -> {nightOrder: {first, other} | null, positions: {rowId: {firstNight?,
         otherNight?}}} */
  var STEPS = { dusk: 1, minioninfo: 1, demoninfo: 1, dawn: 1 };
  function metaNight(bundle, rows, known) {
    known = known || table();
    var meta = (bundle.script || []).filter(function (e) { return e && e.id === '_meta'; })[0] || {};
    var index = rowIndex(rows);
    var out = { nightOrder: null, positions: table() }, order = {};
    [['first', 'firstNight'], ['other', 'otherNight']].forEach(function (p) {
      var list = Array.isArray(meta[p[1]]) ? meta[p[1]] : [];
      var items = [], pick = picker(index);
      list.forEach(function (id) {
        var k = key(id);
        if (STEPS[k] === 1) { items.push({ slug: '@' + k, n: (known[k] || {})[p[1]] }); return; }
        var r = pick(id), slug = rosterSlug(r);
        if (!slug || items.some(function (it) { return it.slug === slug; })) return;
        var n = Number(r.entry[p[1]]) || (known[nameKey(r.name)] || {})[p[1]] || 0;
        items.push({ slug: slug, n: n, row: r.kind === 'new' || r.kind === 'update' ? r : null });
      });
      if (!items.length) return;
      order[p[0]] = items.map(function (it) { return it.slug; });
      // Missing numbers: spread between the neighbours that have one.
      items.forEach(function (it, i) {
        if (!it.row || it.n > 0) return;
        var lo = 0, hi = null, before = 0, after = 0;
        for (var a = i - 1; a >= 0; a--) { before++; if (items[a].n > 0) { lo = items[a].n; break; } }
        for (var b = i + 1; b < items.length; b++) { after++; if (items[b].n > 0) { hi = items[b].n; break; } }
        // Dawn is 9999, a marker rather than a position: spreading towards it
        // would number a character in the thousands.
        var n = hi != null && hi > lo && hi < 9999 ? lo + (hi - lo) * before / (before + after) : lo + 0.01 * before;
        it.n = Math.round(Math.max(n, 0.01) * 10000) / 10000;
        (out.positions[it.row.id] = out.positions[it.row.id] || {})[p[1]] = it.n;
      });
    });
    if (order.first || order.other) out.nightOrder = order;
    return out;
  }

  /* The almanac's two night lists, by name, as the script's arranged
     nightOrder. A name not on the roster drops out; the wiki slots anything
     missing in by its own number. */
  function nightOrder(bundle, rows) {
    var index = rowIndex(rows.filter(rosterSlug), ['name']);
    var pick = function (names) {
      var take = picker(index);
      return (names || []).map(function (n) { return rosterSlug(take(n)); })
        .filter(function (s, i, all) { return s && all.indexOf(s) === i; });
    };
    var names = bundle.nightOrderNames || {};
    var out = {};
    if (pick(names.first).length) out.first = pick(names.first);
    if (pick(names.other).length) out.other = pick(names.other);
    return out.first || out.other ? out : null;
  }

  /* The script or collection page. extra: {logo, background, nightOrder,
     jinxEdits}. A collection is a shelf: include[] and order[], no night
     order or jinx list. opts.setName is the name typed on the form, over the
     source's own (a script JSON often has none). Where the project's prose
     goes is the person's choice:
       opts.synopsis         [synopsis] | description | skip
       opts.projectOverview  [gameplay] | synopsis | description | skip
       opts.changelog        [wikipage] | box | skip
     With opts.keepJson the uploaded file itself is the page's JSON, unless it
     is over the Worker's 100 KB cap (PAGE_JSON_MAX in worker.js). */
  var PAGE_JSON_MAX = 100000;
  function setPage(bundle, opts, slug, rosterSlugs, extra) {
    extra = extra || {};
    var meta = bundle.meta || {};
    var prose = bundle.prose || {};
    var name = opts.setName || meta.name || slug;
    var page = {
      name: name,
      author: opts.creator || meta.author || '',
      status: opts.status === 'published' ? 'published' : 'draft'
    };
    var put = function (where, text) {
      if (!text || where === 'skip') return;
      page[where] = page[where] ? page[where] + '\n\n' + text : text;
    };
    put(opts.synopsis || 'synopsis', prose.synopsis && prose.synopsis.plain);
    put(opts.projectOverview || 'gameplay', prose.overview && prose.overview.plain);
    if (opts.changelog === 'box' && prose.changelog && prose.changelog.plain) {
      page.customBoxes = [{ title: 'Changelog', content: prose.changelog.wiki || prose.changelog.plain }];
    }
    if (opts.keepJson && Array.isArray(bundle.script)) {
      var json = JSON.stringify(bundle.script);
      if (json.length <= PAGE_JSON_MAX) page.customJson = json;
    }
    if (extra.logo) page.logo = extra.logo;
    if (extra.background) page.theme = { background: extra.background };
    if (opts.publicEdit) page.publicEdit = opts.publicEdit;
    if (opts.destination === 'collection') {
      return Object.assign(page, { id: slug, slug: slug, displayName: name,
        match: [], include: rosterSlugs, exclude: [], order: rosterSlugs });
    }
    page.slug = slug;
    page.characters = rosterSlugs;
    if (extra.nightOrder) page.nightOrder = extra.nightOrder;
    if (extra.jinxEdits) page.jinxEdits = extra.jinxEdits;
    if (meta.bootlegger && meta.bootlegger.length) page.bootlegger = meta.bootlegger;
    if (meta.almanac) page.almanac = meta.almanac;
    if (meta.hideTitle) page.hideTitle = true;
    return page;
  }

  /* Re-importing over your own script or collection: the roster, night order,
     jinxes and bootlegger rules come from the source; prose, logo and
     background only fill what the page has none of; its theme, boxes, sharing
     and publish state stay. A collection ADDS the import's characters to its
     members, so ones put there by hand are kept. */
  function mergeSetPage(page, fresh) {
    var d = page && page.data && typeof page.data === 'object' ? page.data : {};
    var out = Object.assign({}, d, { slug: page.slug });
    ['characters', 'nightOrder', 'jinxEdits', 'bootlegger', 'almanac', 'hideTitle', 'customJson'].forEach(function (k) {
      if (Object.prototype.hasOwnProperty.call(fresh, k)) out[k] = fresh[k];
    });
    if (fresh.include) {
      out.include = addTagList(clean(d.include), fresh.include);
      out.order = addTagList(clean(d.order), fresh.include);
    }
    ['synopsis', 'gameplay', 'description', 'logo', 'author', 'customBoxes'].forEach(function (k) {
      if (empty(out[k]) && !empty(fresh[k])) out[k] = fresh[k];
    });
    if (fresh.theme && fresh.theme.background && !(out.theme && out.theme.background)) {
      out.theme = Object.assign({}, out.theme, { background: fresh.theme.background });
    }
    out.status = page.status === 'draft' ? 'draft' : 'published';
    if (page.updatedAt) out.baseUpdatedAt = page.updatedAt;
    return out;
  }

  // The changelog, as a /p/ page under the new script or collection.
  function changelogPage(bundle, opts, parentType, parentSlug) {
    var cl = bundle.prose && bundle.prose.changelog;
    if (!cl || !cl.wiki || (opts.changelog && opts.changelog !== 'wikipage')) return null;
    var meta = bundle.meta || {};
    return {
      title: meta.name ? meta.name + ' Changelog' : 'Changelog',
      author: opts.creator || meta.author || '',
      body: cl.wiki, parentType: parentType, parentSlug: parentSlug,
      status: opts.status === 'published' ? 'published' : 'draft'
    };
  }

  /* What the wiki takes for each text field of a page (PAGE_FIELD_CAPS and
     WIKI_FIELD_CAPS in worker.js). A save over one is refused, so the
     source's text is cut to fit first, and the cut is reported: fit() trims
     `o` in place and returns the labels of what it shortened. */
  var CAPS = {
    set: { name: 120, displayName: 120, author: 80, description: 2000, synopsis: 4000, gameplay: 4000 },
    page: { title: 160, author: 80, body: 60000 },
    character: {}
  };
  var BOX_TITLE = 120, BOX_TEXT = 4000;
  function fit(o, kind, label) {
    var cut = [], pre = label ? label + ' ' : '';
    var trim = function (obj, k, max, what) {
      if (typeof obj[k] !== 'string' || obj[k].trim().length <= max) return;
      obj[k] = obj[k].trim().slice(0, max);
      cut.push(pre + what + ' (' + max + ' characters)');
    };
    var caps = CAPS[kind] || {};
    Object.keys(caps).forEach(function (k) { if (k !== 'displayName') trim(o, k, caps[k], k === 'body' ? 'text' : k); });
    if (typeof o.displayName === 'string') o.displayName = o.displayName.trim().slice(0, caps.displayName || BOX_TITLE);
    (Array.isArray(o.customBoxes) ? o.customBoxes : []).forEach(function (b) {
      if (!b) return;
      var name = '"' + String(b.title || 'box').slice(0, 40) + '" box';
      trim(b, 'title', BOX_TITLE, name + ' title');
      trim(b, 'content', BOX_TEXT, name);
    });
    return cut;
  }

  var api = {
    TEAMS: TEAMS, MECHANICS: MECHANICS, IF_PRESENT: IF_PRESENT, FILL_EMPTY: FILL_EMPTY,
    key: key, nameKey: nameKey, fit: fit, abilityKey: abilityKey, ownIndex: ownIndex, pool: pool, settle: settle, writeAll: writeAll, ownInfo: ownInfo, wikiIndex: wikiIndex, plan: plan,
    character: character, merge: merge,
    artPlan: artPlan, rosterSlug: rosterSlug, roster: roster, jinxes: jinxes,
    nightOrder: nightOrder, metaNight: metaNight, setPage: setPage, mergeSetPage: mergeSetPage,
    changelogPage: changelogPage
  };
  root.Importer = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
