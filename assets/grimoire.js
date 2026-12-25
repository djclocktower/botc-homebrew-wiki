/* Grimoire (/grimoire): the page. A virtual grimoire for playing in person
   or running a text game: seats, characters, reminders, deaths, votes, the
   night sheet. No server and no live session; the game is kept in this
   browser (localStorage botc_grimoire).

   The RULES are not here. They are assets/grimoire-logic.js, a port of Town
   Square (clocktower.live) that a test compares with the original. The DATA
   is the wiki's own: official characters through official-roles.js, wiki
   characters from the card feed, night order through PageRender.nightItems
   and jinxes through PageRender.scriptJinxes, the calls a script page makes.
   This file draws, and keeps the state. */
(function () {
  'use strict';
  var L = window.GrimoireLogic;
  var H = window.GrimoireHelp || null;   // help on top of the rules; the page works without it
  var STORE = 'botc_grimoire';
  var TEAMS = [['townsfolk', 'Townsfolk'], ['outsider', 'Outsiders'], ['minion', 'Minions'], ['demon', 'Demons'],
    ['traveller', 'Travellers'], ['fabled', 'Fabled'], ['loric', 'Loric'], ['other', 'Other']];
  var EDITIONS = [['tb', 'Trouble Brewing'], ['bmr', 'Bad Moon Rising'], ['snv', 'Sects & Violets'], ['all', 'Every official character']];
  var ROOT = (window.BotcData && window.BotcData.root) ? window.BotcData.root() : '';

  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function json(path) {
    return window.BotcData ? window.BotcData.json(path)
      : fetch(path).then(function (r) { if (!r.ok) throw new Error(path); return r.json(); });
  }

  /* ── the registry: every character this game can name ── */
  var officials = [];            // every official character, as roles
  var officialById = {};         // 'imp' -> role
  var wikiBySlug = null;         // the card feed, once asked for
  var info = [];                 // minion / demon info steps of the first night
  var script = { kind: 'edition', id: 'tb', name: 'Trouble Brewing', roles: [], fabled: [] };
  var byId = {};                 // every role in reach, by id
  var otherTravellers = [];

  function fixTeam(t) { t = String(t || '').toLowerCase(); return t === 'traveler' ? 'traveller' : t; }
  function list(v) { return Array.isArray(v) ? v.filter(function (x) { return typeof x === 'string' && x; }) : []; }
  // A wiki or official character object as the role the rules work with.
  function makeRole(c, raw) {
    raw = raw || c;
    var PR = window.PageRender;
    var img = Array.isArray(c.image) ? c.image[0] : c.image;
    var icon = '';
    try { icon = PR && (c.art || c.official) ? PR.thumbSrc(c, ROOT) : ''; } catch (e) {}
    if (!icon && typeof img === 'string' && /^https:\/\//i.test(img)) icon = img;
    var page = c.page || (c.slug && !c.isCustom ? 'c/' + c.slug : '');
    return {
      id: c.slug, name: c.name || c.slug, team: fixTeam(c.team), ability: c.ability || '',
      firstNight: Number(c.firstNight) || 0, otherNight: Number(c.otherNight) || 0,
      firstNightReminder: c.firstNightReminder || '', otherNightReminder: c.otherNightReminder || '',
      reminders: list(raw.reminders), remindersGlobal: list(raw.remindersGlobal),
      setup: !!raw.setup, icon: icon, grimPick: c.grimPick || null,
      fallback: c.official && typeof img === 'string' ? img : '',
      href: page ? (/^https?:/i.test(page) ? page : ROOT + page.replace(/\.html$/, '')) : '',
      official: !!c.official, creator: c.creator || '', src: c
    };
  }
  function loadOfficials() {
    return Promise.all([
      json('assets/roles.json'),
      json('assets/night-order.json').catch(function () { return null; }),
      json('assets/official-jinxes.json').catch(function () { return null; })
    ]).then(function (got) {
      var rawById = {};
      got[0].forEach(function (r) { rawById[L.cleanId(r.id)] = r; });
      if (window.PageRender && got[1]) window.PageRender.setNightMeta(got[1].meta);
      officials = window.OfficialRoles.buildOfficialRoles(got[0], got[1], got[2]).map(function (c) {
        var role = makeRole(c, rawById[L.cleanId(c.id)]);
        officialById[L.cleanId(c.id)] = role;
        return role;
      });
    });
  }
  function loadWiki() {
    if (wikiBySlug) return Promise.resolve();
    return json('characters.json?fields=card').then(function (rows) {
      wikiBySlug = {};
      rows.forEach(function (c) { wikiBySlug[c.slug] = c; });
    });
  }
  // One wiki script's characters, a few KB. Resolves to a finder for
  // rosterScript(), or to nothing with the whole feed loaded: a draft, or an
  // answer that did not come.
  function loadScriptChars(slug) {
    if (wikiBySlug) return Promise.resolve();
    return json('characters.json?fields=card&script=' + encodeURIComponent(slug)).then(function (rows) {
      var by = Object.create(null);
      rows.forEach(function (c) { if (c && c.slug) by[c.slug] = c; });
      return function (s) { return by[s] ? makeRole(by[s]) : null; };
    }).catch(loadWiki);
  }
  function isStory(role) { return role.team === 'fabled' || role.team === 'loric'; }

  /* Night positions. Every character is ranked by PageRender.nightItems, the
     list a script page prints, so a script's hand-arranged night order is the
     order here and the info steps sit where the wiki's data puts them. The
     rules then only ever compare numbers. */
  var again = { first: [], other: [] };   // a character's later actions of one night
  function rankNights() {
    var PR = window.PageRender;
    var all = Object.keys(byId).map(function (k) { return byId[k]; });
    info = [];
    again = { first: [], other: [] };
    if (!PR || !PR.nightItems) return;
    var lists;
    try { lists = PR.nightItems(all.map(function (r) { return r.src; }), script.nightOrder || null); }
    catch (e) { return; }
    all.forEach(function (r) { r.firstNight = 0; r.otherNight = 0; });
    [['first', 'firstNight', 'firstNightReminder'], ['other', 'otherNight', 'otherNightReminder']].forEach(function (k) {
      lists[k[0]].forEach(function (it, i) {
        if (it.mark) {
          if (k[0] === 'first' && (it.mark === 'minioninfo' || it.mark === 'demoninfo')) {
            info.push({ id: '@' + it.mark, name: it.c.name, team: it.mark === 'minioninfo' ? 'minion' : 'demon',
              firstNight: i + 1, firstNightReminder: it.r || '', icon: '' });
          }
          return;
        }
        var role = byId[it.c.slug];
        if (!role) return;
        if (role[k[1]]) { again[k[0]].push({ id: role.id + '#' + (i + 1), role: role, n: i + 1, r: it.r }); return; }
        role[k[1]] = i + 1;
        if (it.r) role[k[2]] = it.r;
      });
    });
  }
  /* The night sheets: the rules' own list, plus the later actions of a
     character that acts more than once. Those rows have an id of their own
     (each is ticked off by itself) and `of`, the character. */
  function nightSheets(players) {
    var out = L.nightSheet(script.roles, players, S.fabled, info);
    [['first', 'firstNight'], ['other', 'otherNight']].forEach(function (p) {
      var rows = out[p[0]];
      again[p[0]].forEach(function (a) {
        var base = rows.filter(function (r) { return r.id === a.role.id; })[0];
        if (!base) return;
        var row = Object.assign({}, base, { id: a.id, of: a.role.id });
        row[p[1]] = a.n;
        row[p[1] + 'Reminder'] = a.r;
        rows.push(row);
      });
      rows.sort(function (x, y) { return x[p[1]] - y[p[1]]; });
    });
    return out;
  }
  function setScript(next) {
    script = next;
    byId = {};
    script.roles.forEach(function (r) { byId[r.id] = r; });
    script.fabled = (script.fabled || []).concat(officials.filter(isStory))
      .filter(function (r, i, a) { return a.findIndex(function (x) { return x.id === r.id; }) === i; });
    script.fabled.forEach(function (r) { byId[r.id] = r; });
    otherTravellers = officials.filter(function (r) { return r.team === 'traveller' && !byId[r.id]; });
    otherTravellers.forEach(function (r) { byId[r.id] = r; });
    rankNights();
  }
  function editionScript(id) {
    var name = (EDITIONS.filter(function (e) { return e[0] === id; })[0] || EDITIONS[0])[1];
    var roles = officials.filter(function (r) { return !isStory(r) && (id === 'all' || r.src.edition === id); });
    return { kind: 'edition', id: id, name: name, author: '', roles: roles, fabled: [] };
  }
  // A roster of wiki slugs ('off-imp' is an official character).
  function rosterScript(base, slugs, find) {
    var roles = [], fabled = [], missing = 0;
    (slugs || []).forEach(function (slug) {
      var role = /^off-/.test(slug) ? officialById[slug.slice(4)] : find ? find(slug) : (wikiBySlug[slug] ? makeRole(wikiBySlug[slug]) : null);
      if (!role) { missing++; return; }
      (isStory(role) ? fabled : roles).push(role);
    });
    return Object.assign({ roles: roles, fabled: fabled, missing: missing }, base);
  }
  /* A script JSON. Its own night order (`_meta.firstNight`, written by the
     Script Builder and the wiki's exports) is the order here, and the wiki's
     credits entry is not a character. */
  function customScript(entries, name) {
    var credits = window.CREDITS_FABLED_ID || 'botchomebrewwiki';
    var got = L.customRoles(entries.filter(function (e) {
      return L.cleanId(e && typeof e === 'object' ? e.id : e) !== credits;
    }), function (id) { return officialById[id] || null; });
    function wrap(r) {
      if (r.src) return r;
      var c = Object.assign({}, r, { slug: 'x-' + r.id, isCustom: true });
      if (Array.isArray(c.jinxes)) c.jinxes = c.jinxes.map(function (j) { return Object.assign({}, j); });
      return makeRole(c);
    }
    var roles = got.roles.map(wrap), fabled = got.fabled.map(wrap), meta = got.meta || {}, slugOf = Object.create(null), night = {};
    roles.concat(fabled).forEach(function (r) { slugOf[r.official ? r.id.replace(/^off-/, '') : r.src.id] = r.id; });
    [['first', 'firstNight'], ['other', 'otherNight']].forEach(function (p) {
      var order = list(meta[p[1]]).map(function (id) {
        id = L.cleanId(id);
        return /^(dusk|minioninfo|demoninfo|dawn)$/.test(id) ? '@' + id : slugOf[id];
      }).filter(Boolean);
      if (order.length) night[p[0]] = window.PageRender ? window.PageRender.nightKeys(order) : order;
    });
    return {
      kind: 'custom', json: entries,
      name: meta.name || name || 'Custom script', author: meta.author || '',
      logo: meta.logo || '', hideTitle: !!meta.hideTitle,
      nightOrder: night.first || night.other ? night : null,
      roles: roles, fabled: fabled
    };
  }
  /* The Script Builder's scripts. They sit in the browser under the account
     that is signed in (BotcData.toolSession), so a key is asked for, never
     assumed. */
  function builderKeys() {
    return window.BotcData && window.BotcData.toolSession ? window.BotcData.toolSession()
      : Promise.resolve({ owner: '', key: function (k) { return k; } });
  }
  function readJSON(key, or) {
    try { var v = JSON.parse(localStorage.getItem(key)); return v && typeof v === 'object' ? v : or; } catch (e) { return or; }
  }
  function obj(v) { return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; }
  function has(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }
  /* A builder script as roles, with what it changes for itself: a reworded
     ability (`abilities`) and characters made for it alone (`ownChars`, 'x-'
     slugs). The script is kept WITH the game (chars, meta): the builder moves
     on to another script, and a game under way must not lose its characters. */
  function builderScript(chars, meta) {
    chars = list(chars); meta = obj(meta);
    var own = obj(meta.ownChars), said = obj(meta.abilities), theme = obj(meta.theme), keep = {}, made = [], logo = meta.exportLogo || meta.logo || meta.header || '';
    ['name', 'author', 'exportLogo', 'logo', 'header', 'exportBg', 'hideTitle', 'theme', 'grimoire', 'nightOrder', 'jinxEdits', 'abilities', 'ownChars'].forEach(function (k) {
      if (meta[k]) keep[k] = meta[k];
    });
    if (meta.exportBg) theme = Object.assign({}, theme, { background: meta.exportBg });
    var next = rosterScript({ kind: 'builder', chars: chars, meta: keep, name: meta.name || 'Untitled script', author: meta.author || '', logo: logo, hideTitle: !!meta.hideTitle,
      theme: theme, look: meta.grimoire || null, nightOrder: meta.nightOrder || null, jinxEdits: meta.jinxEdits || null }, chars, function (slug) {
      if (has(own, slug)) return makeRole(Object.assign({ creator: meta.author || '' }, obj(own[slug]), { slug: slug, isCustom: true }));
      var row = wikiBySlug[slug];
      return row ? makeRole(typeof said[slug] === 'string' && has(said, slug) ? Object.assign({}, row, { ability: said[slug] }) : row) : null;
    });
    return next;
  }
  // Rebuild the script a saved game names. Resolves to a script object.
  function resolveScript(d) {
    d = d || {};
    if (d.kind === 'custom' && Array.isArray(d.json)) return Promise.resolve(customScript(d.json, d.name));
    if (d.kind === 'builder') {
      // A game's own copy, or (none given) the script open in the builder now.
      return Promise.all([loadWiki(), Array.isArray(d.chars) ? null : builderKeys()]).then(function (got) {
        var at = got[1];
        return at ? builderScript(readJSON(at.key('botc_script'), []), readJSON(at.key('botc_script_meta'), {})) : builderScript(d.chars, d.meta);
      });
    }
    if (d.kind === 'collection' && d.id) {
      return Promise.all([loadWiki(), json('collections.json')]).then(function (got) {
        var row = got[1].filter(function (c) { return (c.id || c.slug) === d.id || c.slug === d.id; })[0];
        if (!row) throw new Error('That collection is not on the wiki.');
        var PR = window.PageRender, rows = Object.keys(wikiBySlug).map(function (k) { return wikiBySlug[k]; });
        return rosterScript({ kind: 'collection', id: row.id || row.slug, name: row.displayName || row.id, author: row.author || '',
          logo: row.logo || row.header || '', theme: row.theme || null },
          PR.sortCollectionMembers(row, PR.resolveCollectionMembers(row, rows)).map(function (c) { return c.slug; }));
      });
    }
    if (d.kind === 'wiki' && d.slug) {
      return Promise.all([
        loadScriptChars(d.slug),
        json('scripts.json?fields=browse'),
        fetch('/api/page?type=script&slug=' + encodeURIComponent(d.slug)).then(function (r) { return r.ok ? r.json() : null; })
          .catch(function () { return null; })
      ]).then(function (got) {
        var row = (got[1] || []).filter(function (s) { return s.slug === d.slug; })[0];
        var full = got[2] && (got[2].data || got[2].page || got[2]);
        if (!row && !(full && full.characters)) throw new Error('That script is not on the wiki.');
        row = row || full;
        // Somebody the small answer lacks: the whole feed settles it.
        var short = got[0] && list(row.characters).some(function (s) { return !/^off-/.test(s) && !got[0](s); });
        var open = function (find) { return rosterScript({ kind: 'wiki', slug: d.slug, name: row.name || d.slug, author: row.author || '',
          logo: (full && (full.logo || full.header)) || row.logo || row.header || '', hideTitle: !!(full && full.hideTitle), theme: (full && full.theme) || null, look: (full && full.grimoire) || null,
          nightOrder: full && full.nightOrder || null, jinxEdits: full && full.jinxEdits || null }, row.characters, find); };
        return short ? loadWiki().then(function () { return open(); }, function () { return open(got[0]); }) : open(got[0]);
      });
    }
    return Promise.resolve(editionScript(d.id || 'tb'));
  }

  /* ── the game ── */
  var S = {
    players: [], bluffs: [null, null, null], fabled: [],
    isPublic: false, isNight: false, day: 0, numbers: true,
    nomination: null, votes: [], marked: -1, history: [],
    log: [],                     // what happened, in order: {d: day, n: night, t: text}
    exec: null                   // the last execution: {day, k: seat key, name, role: character id}
  };
  var pending = null;            // {kind: 'move'|'swap'|'nominate', from}
  /* Every seat and every reminder carries a key (`k`) of its own, so a
     redraw can find the element it had before and move it rather than draw
     a new one: that is what lets a seat glide to its new place, a token
     flip, a shroud fall. Keys are kept in the saved game and the undo list. */
  var nextKey = 1;
  function keyed(o, k) {
    k = Number(k) || 0;
    if (k >= nextKey) nextKey = k + 1;
    o.k = k || nextKey++;
    return o;
  }
  var NOTE_MAX = 400;
  function newSeat(name) { return keyed(L.newPlayer(name)); }
  function newReminder(role, name) { return keyed({ role: role, name: name }); }

  // The game as data: what is saved, what a game file holds, what undo keeps.
  function gameData() {
    return {
        v: 1,
        script: { kind: script.kind, id: script.id, slug: script.slug, name: script.name, json: script.json, chars: script.chars, meta: script.meta },
        players: S.players.map(function (p) {
          return { k: p.k, name: p.name, pronouns: p.pronouns, note: p.note || '', role: p.role ? p.role.id : '', claim: p.claim ? p.claim.id : '', cause: p.cause ? p.cause.id : '',
            reminders: p.reminders.map(function (r) { return r.until ? { k: r.k, role: r.role, name: r.name, until: r.until, at: r.at || 0 } : { k: r.k, role: r.role, name: r.name }; }),
            isDead: p.isDead, isVoteless: p.isVoteless };
        }),
        bluffs: S.bluffs.map(function (r) { return r ? r.id : ''; }),
        fabled: S.fabled.map(function (r) { return r.id; }),
        isPublic: S.isPublic, isNight: S.isNight, day: S.day, numbers: S.numbers,
        nomination: S.nomination, votes: S.votes, marked: S.marked, history: S.history,
        log: S.log, exec: S.exec
    };
  }
  // A browser that will not keep the game (private browsing, storage full)
  // says so once, and the menu then offers the file.
  var unsaved = false;
  function save() {
    try {
      localStorage.setItem(STORE, JSON.stringify(gameData()));
      unsaved = false;
    } catch (e) {
      if (!unsaved) setTimeout(function () { toast('This browser is not keeping the game. Save it to a file from the menu.'); }, 0);
      unsaved = true;
    }
  }
  function saved() {
    try { var d = JSON.parse(localStorage.getItem(STORE)); return d && d.v === 1 ? d : null; } catch (e) { return null; }
  }
  // Put a saved game (or the game in hand) onto the script now loaded:
  // a character the script does not have leaves its seat.
  function adopt(d) {
    var list = (Array.isArray(d.players) ? d.players : []).filter(function (p) { return p && typeof p === 'object'; }).slice(0, L.MAX_PLAYERS);
    // Keys must stay unique: a hand-edited file could repeat one or leave
    // some out, and two seats with one key would be one element.
    var seen = {};
    function own(k) { k = Number(k) || 0; if (!k || seen[k]) return 0; seen[k] = 1; return k; }
    list.forEach(function (p) {
      if (Number(p.k) >= nextKey) nextKey = Number(p.k) + 1;
      (Array.isArray(p.reminders) ? p.reminders : []).forEach(function (r) { if (r && Number(r.k) >= nextKey) nextKey = Number(r.k) + 1; });
    });
    pending = null;
    S.players = list.map(function (p) {
      var q = keyed(L.newPlayer(String(p.name || '')), own(p.k));
      q.pronouns = String(p.pronouns || '');
      q.note = String(p.note || '').slice(0, NOTE_MAX);
      q.role = byId[p.role && p.role.id ? p.role.id : p.role] || null;
      q.claim = byId[p.claim && p.claim.id ? p.claim.id : p.claim] || null;
      q.cause = p.isDead ? byId[p.cause && p.cause.id ? p.cause.id : p.cause] || null : null;
      q.reminders = (Array.isArray(p.reminders) ? p.reminders : []).filter(function (r) { return r && r.name; })
        .map(function (r) {
          var x = keyed({ role: String(r.role || 'custom'), name: String(r.name) }, own(r.k));
          // A reminder with an end: 'dusk' or 'dawn', and the phase it was placed in.
          if (r.until === 'dusk' || r.until === 'dawn') { x.until = r.until; x.at = Math.floor(Number(r.at)) || 0; }
          return x;
        });
      q.isDead = !!p.isDead; q.isVoteless = !!p.isVoteless && q.isDead;
      return q;
    });
    S.bluffs = [0, 1, 2].map(function (i) { var b = (Array.isArray(d.bluffs) ? d.bluffs : [])[i]; return byId[b && b.id ? b.id : b] || null; });
    S.fabled = (Array.isArray(d.fabled) ? d.fabled : []).map(function (f) { return byId[f && f.id ? f.id : f]; }).filter(Boolean);
    S.isPublic = !!d.isPublic; S.isNight = !!d.isNight; S.numbers = d.numbers !== false;
    S.day = Math.max(Math.min(Math.floor(Number(d.day)) || 0, 99), S.isNight ? 1 : 0);
    var n = S.players.length;
    var nom = Array.isArray(d.nomination) && d.nomination.length === 2 &&
      d.nomination.every(function (x) { return x >= 0 && x < n; }) ? d.nomination : null;
    S.nomination = nom; S.votes = nom && Array.isArray(d.votes) ? d.votes : [];
    S.marked = d.marked >= 0 && d.marked < n ? d.marked : -1;
    S.history = Array.isArray(d.history) ? d.history.slice(-200) : [];
    S.log = (Array.isArray(d.log) ? d.log : []).filter(function (e) { return e && typeof e.t === 'string'; }).slice(-LOG_MAX)
      .map(function (e) { return { d: Math.floor(Number(e.d)) || 0, n: !!e.n, t: e.t.slice(0, 200) }; });
    var x = d.exec;
    S.exec = x && typeof x === 'object' && Number(x.day) >= 0 ? { day: Math.floor(Number(x.day)) || 0, k: Number(x.k) || 0,
      name: String(x.name || '').slice(0, 60), role: String(x.role || '') } : null;
  }
  /* The game log: public facts only (deaths, executions, votes), so it can
     be read out or copied in front of the players. */
  var LOG_MAX = 300;
  function note(text) {
    S.log.push({ d: S.day, n: S.isNight, t: text });
    if (S.log.length > LOG_MAX) S.log = S.log.slice(-LOG_MAX);
  }
  // Every death and revival goes through here: the shroud and the seat menu.
  function setStatus(i, asPlayers) {
    var p = S.players[i], was = p.isDead, ghost = p.isVoteless;
    L.toggleStatus(p, asPlayers);
    if (p.isDead && !was) {
      if (S.marked === i) {
        S.marked = -1;
        S.exec = { day: S.day, k: p.k, name: p.name, role: p.role ? p.role.id : '' };
        note(p.name + ' was executed.');
      } else note(p.name + ' died.');
    } else if (!p.isDead && was) {
      p.cause = null;
      if (S.exec && S.exec.k === p.k && S.exec.day === S.day) S.exec = null;
      note(p.name + ' is alive again.');
    } else if (p.isVoteless && !ghost) note(p.name + ' used their last vote.');
  }
  // Votes closed today, by seat key, exiles apart: once a day each way.
  function today(field, k) {
    return S.history.some(function (h) { return h.day === S.day && h.type !== 'Exile' && h[field] === k; });
  }
  function useScript(next) {
    var keep = { players: S.players, bluffs: S.bluffs, fabled: S.fabled, isPublic: S.isPublic, isNight: S.isNight, day: S.day,
      numbers: S.numbers, nomination: S.nomination, votes: S.votes, marked: S.marked, history: S.history, log: S.log, exec: S.exec };
    setScript(next);
    adopt(keep);
    forget();
    changed();
  }
  /* Undo and redo: every change keeps the game as it was before, up to a
     hundred steps. The list is this page's only; a new script empties it,
     as a character from another script could not come back. */
  var undos = [], redos = [], lastSnap = null;
  function forget() { undos = []; redos = []; lastSnap = null; stamps = []; keepStamps(); }
  /* The table as it stood at the end of each phase, to go back to (menu:
     "Go back to"). Kept beside the game, without the script; going back is
     one undo step. */
  var STAMPS = 'botc_grimoire_stamps', STAMPS_MAX = 40, stamps = [];
  try { stamps = (JSON.parse(localStorage.getItem(STAMPS)) || []).filter(function (x) { return x && x.name && x.d; }).slice(-STAMPS_MAX); } catch (e) { stamps = []; }
  function keepStamps() { try { localStorage.setItem(STAMPS, JSON.stringify(stamps)); } catch (e) {} }
  function stamp() {
    var d = gameData(); delete d.isPublic; delete d.script;
    stamps.push({ name: phaseName(), d: d });
    if (stamps.length > STAMPS_MAX) stamps.shift();
    keepStamps();
  }
  function openStamps() {
    openModal('Go back to', '<div class="gm-menu"><div class="gm-group">' + stamps.map(function (x, i) { return [x, i]; }).reverse().map(function (x) {
      var alive = x[0].d.players.filter(function (p) { return !p.isDead; }).length;
      return '<button type="button" class="gm-item" data-act="x-stamp" data-i="' + x[1] + '"><span class="gm-ii">' + MI.log + '</span><span>End of ' + esc(x[0].name) +
        '<small> ' + alive + ' alive</small></span></button>';
    }).join('') + '</div></div><p class="gm-aside">Undo brings you back here.</p>', 'gm-narrow');
  }
  /* Which side of the Grimoire is showing is not a step of the game: it
     makes no undo step, and undo never turns the Town Square back into the
     Grimoire in front of the players. */
  function snap() { var d = gameData(); delete d.isPublic; return JSON.stringify(d); }
  function changed() {
    var now = snap();
    if (lastSnap !== null && now !== lastSnap) {
      undos.push(lastSnap);
      if (undos.length > 100) undos.shift();
      redos = [];
    }
    lastSnap = now;
    save(); draw();
  }
  function travel(from, to) {
    if (!from.length) return;
    to.push(lastSnap);
    var d = JSON.parse(from.pop());
    var view = S.isPublic;
    stopSweep(); pending = null; selection = null;
    adopt(d);
    S.isPublic = view;
    lastSnap = snap();
    save(); draw();
  }

  /* ── redrawing without starting over ──
     Every part of the page is still written as HTML, but instead of
     replacing what is there, morph() walks the new markup beside the old
     and changes only what differs. An element with a data-key is matched
     by that key, the rest by position and tag. So a seat that moves keeps
     its element and glides (a CSS transition on left/top), something new
     plays its entrance (a CSS animation, which runs once per element), and
     a keyed element that is gone fades out before it is removed. */
  var still = matchMedia('(prefers-reduced-motion: reduce)');
  function moving() { return !still.matches; }
  function frag(html) { var t = document.createElement('template'); t.innerHTML = html; return t.content; }
  function syncAttrs(o, n) {
    // A token's icon is placed once it has loaded (see FIT); a redraw made
    // before that has no style for it, and must not take the placing away.
    var keepStyle = o.tagName === 'IMG' && o.hasAttribute('data-fit') && !n.hasAttribute('style') &&
      o.getAttribute('src') === n.getAttribute('src');
    var i, a;
    for (i = o.attributes.length - 1; i >= 0; i--) {
      a = o.attributes[i].name;
      if (!n.hasAttribute(a) && !(a === 'style' && keepStyle)) o.removeAttribute(a);
    }
    for (i = 0; i < n.attributes.length; i++) {
      a = n.attributes[i];
      if (o.getAttribute(a.name) !== a.value) o.setAttribute(a.name, a.value);
    }
  }
  function syncNode(o, n) {
    if (o.nodeType !== 1) { if (o.data !== n.data) o.data = n.data; return; }
    syncAttrs(o, n);
    morphKids(o, n, false);
  }
  function morphKids(from, to, loose) {
    var want = Array.prototype.slice.call(to.childNodes), byKey = {}, rest = [];
    Array.prototype.forEach.call(from.childNodes, function (c) {
      if (c.nodeType === 1 && c.hasAttribute('data-gone')) return;
      var k = c.nodeType === 1 && c.getAttribute('data-key');
      if (k) byKey[k] = c; else rest.push(c);
    });
    var out = want.map(function (n) {
      var k = n.nodeType === 1 && n.getAttribute('data-key'), o = null, j;
      if (k) { o = byKey[k] || null; delete byKey[k]; }
      else for (j = 0; j < rest.length; j++) {
        var c = rest[j];
        if (c && c.nodeType === n.nodeType && (n.nodeType !== 1 || c.tagName === n.tagName)) { o = c; rest[j] = null; break; }
      }
      if (o) { syncNode(o, n); return o; }
      if (loose && n.nodeType === 1) born.push(n);
      return n;
    });
    Object.keys(byKey).forEach(function (k) { leave(byKey[k], loose); });
    rest.forEach(function (c) { if (c) c.remove(); });
    if (loose) {
      // The board: order does not matter (z-index does the stacking), and
      // moving an element would cut its glide short, so only add.
      out.forEach(function (n) { if (n.parentNode !== from) from.appendChild(n); });
      return;
    }
    out.forEach(function (n, i) {
      var at = from.childNodes[i];
      while (at && at.nodeType === 1 && at.hasAttribute('data-gone')) at = at.nextSibling;
      if (at !== n) from.insertBefore(n, at || null);
    });
  }
  // A keyed element that is no longer wanted: faded out, then removed.
  function leave(el, fade) {
    if (!fade || !moving() || !el.animate) { el.remove(); return; }
    el.setAttribute('data-gone', '');
    el.style.pointerEvents = 'none';
    var a = el.animate([{ opacity: getComputedStyle(el).opacity }, { opacity: 0, scale: '0.8' }], { duration: 260, easing: 'ease-in', fill: 'forwards' });
    a.onfinish = a.oncancel = function () { el.remove(); };
  }
  var born = [];                 // keyed elements the last loose morph created
  function morph(el, html, loose) { born = []; morphKids(el, frag(html), loose); return born; }
  /* A one-off movement played on an element (the Web Animations API, so a
     redraw that rewrites its class or style cannot cut it short). */
  function fx(el, frames, opts) {
    if (!el || !el.animate || !moving()) return null;
    return el.animate(frames, Object.assign({ duration: 400, easing: 'cubic-bezier(.2,.7,.3,1)' }, opts || {}));
  }

  /* ── drawing ── */
  function svg(size, body) { return '<svg viewBox="0 0 20 20" width="' + size + '" height="' + size + '" aria-hidden="true">' + body + '</svg>'; }
  var ICON = {
    close: svg(18, '<path d="M4 4l12 12M16 4L4 16" fill="none" stroke="currentColor" stroke-width="2.4"/>'),
    plus: svg(14, '<path d="M10 3v14M3 10h14" fill="none" stroke="currentColor" stroke-width="2.6"/>'),
    hand: svg(16, '<path d="M5 11V5h2v4h1V3h2v6h1V4h2v6h1V6h2v7c0 3-2 5-5 5H9c-2 0-3-1-4-3l-2-4 2-1z" fill="currentColor"/>'),
    skull: svg(16, '<path d="M10 2a7 7 0 0 0-4 12.7V17h8v-2.3A7 7 0 0 0 10 2zM7 11a1.6 1.6 0 1 1 0-3.2A1.6 1.6 0 0 1 7 11zm6 0a1.6 1.6 0 1 1 0-3.2 1.6 1.6 0 0 1 0 3.2z" fill="currentColor"/>'),
    cross: svg(16, '<path d="M4 4l12 12M16 4L4 16" fill="none" stroke="currentColor" stroke-width="3.4"/>'),
    check: svg(16, '<path d="M3 10l5 5 9-11" fill="none" stroke="currentColor" stroke-width="2.6"/>'),
    eye: svg(20, '<path d="M1 10c2.5-4 5.5-6 9-6s6.5 2 9 6c-2.5 4-5.5 6-9 6s-6.5-2-9-6zm9 3.4a3.4 3.4 0 1 0 0-6.8 3.4 3.4 0 0 0 0 6.8z" fill="currentColor" fill-rule="evenodd"/>'),
    book: svg(20, '<path d="M2 3h6c1 0 2 .5 2 1.5V17c0-.8-1-1.3-2-1.3H2zm16 0h-6c-1 0-2 .5-2 1.5V17c0-.8 1-1.3 2-1.3h6z" fill="none" stroke="currentColor" stroke-width="1.8"/>'),
    moon: svg(18, '<path d="M14.5 13.5A7 7 0 0 1 7 3a7.5 7.5 0 1 0 9.6 9.3 7 7 0 0 1-2.1 1.2z" fill="currentColor"/>'),
    sun: svg(18, '<circle cx="10" cy="10" r="4" fill="currentColor"/><path d="M10 1v3M10 16v3M1 10h3M16 10h3M3.6 3.6l2.2 2.2M14.2 14.2l2.2 2.2M3.6 16.4l2.2-2.2M14.2 5.8l2.2-2.2" stroke="currentColor" stroke-width="1.8"/>'),
    warn: svg(16, '<path d="M10 1.5L19 18H1z" fill="currentColor"/><path d="M10 7v6M10 14.6v1.6" stroke="#211b30" stroke-width="1.8"/>'),
    prev: svg(14, '<path d="M13 3l-7 7 7 7" fill="none" stroke="currentColor" stroke-width="2.6"/>'),
    next: svg(14, '<path d="M7 3l7 7-7 7" fill="none" stroke="currentColor" stroke-width="2.6"/>')
  };
  // The menus' row icons: line drawings in the row's own colour.
  function line(body) { return svg(18, '<g fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' + body + '</g>'); }
  var MI = {
    script: line('<path d="M5 3h9a2 2 0 0 1 2 2v12H7a2 2 0 0 1-2-2zM5 3a2 2 0 0 0-2 2v2h2M8 7h5M8 10h5M8 13h3"/>'),
    add: line('<circle cx="10" cy="10" r="7.5"/><path d="M10 6.5v7M6.5 10h7"/>'),
    deal: line('<circle cx="7.5" cy="8" r="5"/><circle cx="12.5" cy="12" r="5"/>'),
    shuffle: line('<path d="M2 6h3c5 0 5 8 10 8h3M2 14h3c1.6 0 2.7-.8 3.6-1.9M11.4 7.9C12.3 6.8 13.4 6 15 6h3M15.5 3.5L18 6l-2.5 2.5M15.5 11.5L18 14l-2.5 2.5"/>'),
    log: line('<path d="M7 5h10M7 10h10M7 15h10M3 5h.01M3 10h.01M3 15h.01"/>'),
    copy: line('<rect x="7" y="7" width="10" height="10"/><path d="M13 7V3H3v10h4"/>'),
    timer: line('<circle cx="10" cy="11" r="6.5"/><path d="M10 7.5V11l2.5 1.5M8 2h4"/>'),
    numbers: line('<path d="M7.5 3L6 17M14 3l-1.5 14M3.5 7.5h13M3 12.5h13"/>'),
    save: line('<path d="M10 3v9M6.5 8.5L10 12l3.5-3.5M3 13v4h14v-4"/>'),
    open: line('<path d="M10 12V3M6.5 6.5L10 3l3.5 3.5M3 13v4h14v-4"/>'),
    strip: line('<circle cx="10" cy="10" r="7.5"/><path d="M4.7 4.7l10.6 10.6"/>'),
    trash: line('<path d="M3 5.5h14M8 5.5V3h4v2.5M5 5.5l1 11.5h8l1-11.5M8.5 9v5M11.5 9v5"/>'),
    role: line('<circle cx="10" cy="10" r="7.5"/><path d="M10 5.5l1.4 2.9 3.1.4-2.3 2.2.6 3.1L10 12.6l-2.8 1.5.6-3.1-2.3-2.2 3.1-.4z"/>'),
    show: line('<path d="M1.5 10c2.3-3.7 5.2-5.5 8.5-5.5s6.2 1.8 8.5 5.5c-2.3 3.7-5.2 5.5-8.5 5.5S3.8 13.7 1.5 10z"/><circle cx="10" cy="10" r="2.6"/>'),
    rem: line('<circle cx="8.5" cy="11.5" r="6"/><path d="M15.5 2v5M13 4.5h5"/>'),
    dead: line('<path d="M10 2.5a6.5 6.5 0 0 0-3.8 11.8V17h7.6v-2.7A6.5 6.5 0 0 0 10 2.5zM8.5 17v-2M11.5 17v-2"/><circle cx="7.5" cy="9.5" r="1.1"/><circle cx="12.5" cy="9.5" r="1.1"/>'),
    alive: line('<path d="M10 16.5S3 12.3 3 7.6A3.6 3.6 0 0 1 10 6a3.6 3.6 0 0 1 7 1.6c0 4.7-7 8.9-7 8.9z"/>'),
    vote: line('<circle cx="10" cy="10" r="7.5"/><circle cx="10" cy="10" r="2.5"/>'),
    nominate: line('<path d="M3 16.5h8M4.5 13.5l7-7M7.5 5.5l3-3 5 5-3 3zM12.5 12.5l4.5 4.5"/>'),
    rename: line('<path d="M3 17l1-4L14 3l3 3L7 16zM12 5l3 3"/>'),
    name: line('<rect x="2.5" y="5" width="15" height="10"/><path d="M6 10h8"/>'),
    card: line('<rect x="3" y="4" width="14" height="12"/><path d="M6.5 8.5h7M6.5 11.5h4"/>'),
    focus: line('<path d="M3 7V3h4M13 3h4v4M17 13v4h-4M7 17H3v-4"/>'),
    more: line('<path d="M12 5l-5 5 5 5M17 5l-5 5 5 5"/>'),
    less: line('<path d="M8 5l5 5-5 5M3 5l5 5-5 5"/>'),
    keys: line('<rect x="2" y="5" width="16" height="10"/><path d="M5 8h.01M8 8h.01M11 8h.01M14 8h.01M6 12h8"/>'),
    pronouns: line('<path d="M3 4h14v9H9l-4 3.5V13H3z"/>'),
    move: line('<path d="M3 10h13M11.5 5.5L16 10l-4.5 4.5"/>'),
    swap: line('<path d="M3 7h13M12.5 3.5L16 7l-3.5 3.5M17 13H4M7.5 9.5L4 13l3.5 3.5"/>'),
    remove: line('<path d="M5 5l10 10M15 5L5 15"/>')
  };
  // A menu row: its icon and its words. `cls` is gm-danger for what cannot be put back by hand.
  function menuItem(act, icon, label, cls) {
    return '<button type="button" class="gm-item' + (cls ? ' ' + cls : '') + '" data-act="' + act + '"><span class="gm-ii">' + (MI[icon] || '') + '</span><span>' + label + '</span></button>';
  }
  function menuGroups(groups) {
    return '<div class="gm-menu">' + groups.map(function (g) { return g.filter(Boolean).join(''); }).filter(Boolean).map(function (g) {
      return '<div class="gm-group">' + g + '</div>';
    }).join('') + '</div>';
  }
  /* The clock hands: artwork the owner supplied, cut out and shaded gold
     (assets/grimoire/hand-*-v1.webp). Each points up; `pivot` is how far
     down the picture the centre of its ring is, `ratio` its width / height. */
  var HANDS = {
    long: { src: 'hand-long-v1.webp', pivot: 0.9453, ratio: 330 / 1692 },
    short: { src: 'hand-short-v1.webp', pivot: 0.9202, ratio: 393 / 1266 }
  };
  // A hand `len` px from pivot to tip, pivoting at (x, y), turned `deg` from twelve.
  function handHTML(kind, x, y, len, deg) {
    var h = HANDS[kind], H = len / h.pivot, W = H * h.ratio;
    return '<img class="gm-hand gm-hand-' + kind + '" data-key="h-' + kind + '" src="' + ROOT + 'assets/grimoire/' + h.src + '" alt="" style="left:' + (x - W / 2).toFixed(1) + 'px;top:' + (y - H * h.pivot).toFixed(1) +
      'px;width:' + W.toFixed(1) + 'px;height:' + H.toFixed(1) + 'px;transform-origin:50% ' + (h.pivot * 100).toFixed(2) + '%;transform:rotate(' + deg.toFixed(1) + 'deg)">';
  }
  /* Icon files do not agree on where the drawing sits in the picture or how
     much of it it fills, so each is measured once (the box round what is not
     transparent) and placed by that box: the same size and centred on every
     token. A picture that cannot be read (another site's) keeps the CSS. */
  var FIT = {};
  function iconBox(img) {
    var W = img.naturalWidth, H = img.naturalHeight;
    if (!W || !H) return null;
    var k = Math.min(1, 96 / Math.max(W, H)), w = Math.max(1, Math.round(W * k)), h = Math.max(1, Math.round(H * k));
    try {
      var cv = document.createElement('canvas'); cv.width = w; cv.height = h;
      var cx = cv.getContext('2d', { willReadFrequently: true });
      cx.drawImage(img, 0, 0, w, h);
      var d = cx.getImageData(0, 0, w, h).data, x0 = w, y0 = h, x1 = -1, y1 = -1;
      for (var y = 0; y < h; y++) for (var x = 0; x < w; x++) {
        if (d[(y * w + x) * 4 + 3] > 24) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
      }
      if (x1 < 0) return null;
      // As fractions of the picture: the box's centre and its size.
      return { cx: (x0 + x1 + 1) / 2 / w, cy: (y0 + y1 + 1) / 2 / h, bw: (x1 - x0 + 1) / w, bh: (y1 - y0 + 1) / h, ar: W / H };
    } catch (e) { return null; }
  }
  // Where the drawing goes: on a token, a box above the name; elsewhere, the middle.
  var SPOT = { 'gm-ticon': { x: 50, y: 42, w: 60, h: 50 }, 'gm-ricon': { x: 50, y: 40, w: 52, h: 44 }, 'gm-sicon': { w: 96, h: 96 }, 'gm-cicon': { x: 50, y: 50, w: 74, h: 74 } };
  function fitStyle(f, cls) {
    var s = SPOT[cls];
    if (!f || !s) return '';
    if (s.x != null) {
      // Percentages of the token: the picture is sized so the drawing fills the box.
      var pw = Math.min(s.w / f.bw, s.h / f.bh * f.ar), ph = pw / f.ar;
      return 'left:' + (s.x - f.cx * pw).toFixed(2) + '%;top:' + (s.y - f.cy * ph).toFixed(2) + '%;width:' + pw.toFixed(2) + '%;height:' + ph.toFixed(2) + '%;object-fit:fill';
    }
    // In the flow: the element keeps its box, the drawing is scaled and centred in it.
    var bw = f.ar >= 1 ? f.bw : f.bw * f.ar, bh = f.ar >= 1 ? f.bh / f.ar : f.bh;
    var z = Math.min(s.w / 100 / bw, s.h / 100 / bh, 2.4);
    var ox = f.ar >= 1 ? f.cx - 0.5 : (f.cx - 0.5) * f.ar, oy = f.ar >= 1 ? (f.cy - 0.5) / f.ar : f.cy - 0.5;
    return 'transform:scale(' + z.toFixed(3) + ') translate(' + (-ox * 100).toFixed(2) + '%,' + (-oy * 100).toFixed(2) + '%)';
  }
  document.addEventListener('load', function (e) {
    var img = e.target;
    if (!img || img.tagName !== 'IMG' || !img.dataset || !img.dataset.fit) return;
    var src = img.getAttribute('src');
    if (!(src in FIT)) FIT[src] = iconBox(img);
    var st = fitStyle(FIT[src], img.dataset.fit);
    if (st) img.style.cssText = st;
  }, true);
  /* A picture that would not load is remembered, so a redraw (which keeps
     the element and would put the address back) asks for its fallback, or
     for nothing, instead of failing again. */
  var FAILED = {};
  function iconImg(role, cls) {
    if (!role || !role.icon) return '';
    cls = cls || 'gm-ticon';
    var src = role.icon;
    if (FAILED[src]) { src = role.fallback && !FAILED[role.fallback] ? role.fallback : ''; if (!src) return ''; }
    var st = fitStyle(FIT[src], cls);
    return '<img class="' + cls + '" data-fit="' + cls + '" src="' + esc(src) + '" alt="" decoding="async"' +
      (st ? ' style="' + st + '"' : '') + (src === role.icon && role.fallback ? ' data-fb="' + esc(role.fallback) + '"' : '') + '>';
  }
  /* A token as the official ones are printed: the frame, a leaf on the left
     if it acts on the first night and on the right if it acts on other
     nights, a leaf along the top per reminder, the flower if it changes the
     setup, and the name curved along the bottom edge. The art is the Token
     Tool's, in small copies (assets/grimoire/, made from assets/tokens/).
     In the Town Square a seat shows a blank token and nothing private. */
  var ART = ROOT + 'assets/grimoire/';
  function leaf(name) { return '<img class="gm-leaf" src="' + ART + 'leaf-' + name + '-v1.webp" alt="" decoding="async">'; }
  function tokenHTML(role, hidden) {
    if (hidden || !role) return '<span class="gm-tface"></span>';
    var n = Math.min(role.reminders.length, 6);
    var len = Math.max(String(role.name).length, 1);
    var size = Math.max(9, Math.min(20, 315 / len));
    return '<span class="gm-tface">' +
      (role.firstNight ? leaf('first') : '') + (role.otherNight ? leaf('other') : '') +
      (n ? leaf('top' + n) : '') + (role.setup ? leaf('setup') : '') + iconImg(role) +
      '<svg class="gm-tsvg" viewBox="0 0 150 150" aria-hidden="true"><text font-size="' + size.toFixed(1) +
      '"><textPath href="#gm-arc" startOffset="50%" text-anchor="middle">' + esc(role.name) + '</textPath></text></svg></span>';
  }
  function reminderIcon(rem) {
    var role = byId[rem.role];
    if (role) return iconImg(role, 'gm-ricon');
    // Good, Evil and a note of one's own: the two gloves and the quill (the owner's art).
    return '<img class="gm-ricon" src="' + ART + 'rem-' + (rem.role === 'good' ? 'good-v1' : rem.role === 'evil' ? 'evil-v2' : 'note-v1') + '.webp" alt="" decoding="async">';
  }
  /* A reminder token as the Token Tool prints one: the icon raised, and the
     text in Open Sans along the bottom rim, cream with a dark edge, made
     smaller until it fits the arc. */
  function reminderFace(rem) {
    var len = Math.max(String(rem.name).length, 1);
    var size = Math.max(5, Math.min(18, 116 / (len * 0.6)));
    return reminderIcon(rem) + '<svg class="gm-rsvg" viewBox="0 0 100 100" aria-hidden="true"><text font-size="' + size.toFixed(1) +
      '" stroke-width="' + (size * 0.2).toFixed(2) + '"><textPath href="#gm-rarc" startOffset="50%" text-anchor="middle" data-user-content>' +
      esc(rem.name) + '</textPath></text></svg>';
  }

  // Night reminders write *TOKEN* for a token to show; bold is all that means here.
  function marks(text) { return esc(text).replace(/\*([^*\n]+)\*/g, '<b>$1</b>'); }
  function btn(act, label, cls, attrs) {
    return '<button type="button" class="gm-btn' + (cls ? ' ' + cls : '') + '" data-act="' + act + '"' + (attrs || '') + '>' + label + '</button>';
  }

  /* What the edges are showing. None of it is saved. */
  var sheet = { id: '', full: false };   // the paper from the right: chars | first | other
  var tray = '';                         // the tray from the left: bluffs | fabled
  var ticks = {};                        // night sheet rows ticked off, this phase
  var sweep = null;                      // {k, n, paused, done, timer}: the clock hand going round a vote
  // How long the hand rests on each seat, the Storyteller's choice per browser.
  var SPEEDS = [[2000, '2 seconds a seat'], [1000, '1 second a seat'], [500, 'Half a second a seat']], speed = 1;
  try { var sp = localStorage.getItem('botc_grimoire_speed'); if (sp === '0' || sp === '2') speed = +sp; } catch (e) {}
  // The hand is going round (the count of three before it is over).
  function sweeping() { return !!sweep && !sweep.n; }
  function wide() { return $('gm-app').clientWidth >= 900; }

  var ART = ROOT + 'assets/grimoire/';
  var WIKI_LOGO = ART + 'logo-lines-v1.webp';       // the wiki's logo traced as line art
  var EDITION_LOGO = { tb: 'skull-tb-v1.webp', bmr: 'skull-bmr-v1.webp', snv: 'skull-snv-v1.webp' };
  function logoSrc(v) {
    if (Array.isArray(v)) v = v[0];
    if (typeof v !== 'string' || !v) return '';
    if (/^https:\/\//i.test(v)) return v;
    return /^[a-z0-9][\w\-./]*\.(png|jpe?g|webp|gif)$/i.test(v) && v.indexOf('..') < 0 ? ROOT + 'assets/' + v.replace(/^assets\//, '') : '';
  }
  /* The field takes the colour of the script being played: its theme's
     background when that is a real colour, else the main colour of its
     logo, else its accent or panel, an edition's own colour, else the
     wiki's purple. Black, white and grey say nothing about a script, so
     they are passed over. Always dark, so tokens read on it. */
  var EDITION_COLOUR = { tb: '#9b1c1c', bmr: '#b8791a', snv: '#3f3aa8' };
  function hsl(r, g, b) {
    var max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min, h = 0;
    if (d) h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    var l = (max + min) / 2;
    return { h: (h * 60 + 360) % 360, s: d ? d / (1 - Math.abs(2 * l - 1)) : 0, l: l, d: d };
  }
  function hexHSL(c) {
    if (typeof c !== 'string' || !/^#[0-9a-f]{6}$/i.test(c)) return null;
    return hsl(parseInt(c.slice(1, 3), 16) / 255, parseInt(c.slice(3, 5), 16) / 255, parseInt(c.slice(5, 7), 16) / 255);
  }
  // By how far apart the channels are, not by lightness: a deep red or a
  // dark green is a choice, #05070f (a preset's near-black) is not.
  function real(c) { return c && c.d >= 0.06 && c.l < 0.92 ? c : null; }
  /* A picture's main colour: the fullest of 24 hue bins, each pixel counted
     by how colourful it is. null when it is all greys, or cannot be read
     (another site's picture without permission taints the canvas). */
  var HUE = {};
  function logoHue(src) {
    if (!src) return null;
    if (src in HUE) return HUE[src];
    HUE[src] = null;
    var img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = function () {
      try {
        var c = document.createElement('canvas'); c.width = c.height = 40;
        var x = c.getContext('2d'); x.drawImage(img, 0, 0, 40, 40);
        var px = x.getImageData(0, 0, 40, 40).data, bins = [], sat = [], total = 0, i, k;
        for (i = 0; i < 24; i++) { bins.push(0); sat.push(0); }
        for (i = 0; i < px.length; i += 4) {
          var a = px[i + 3] / 255; if (a < 0.5) continue;
          total += 1;
          var p = hsl(px[i] / 255, px[i + 1] / 255, px[i + 2] / 255);
          if (p.s < 0.25 || p.l < 0.15 || p.l > 0.88) continue;
          k = Math.floor(p.h / 15) % 24; bins[k] += p.s; sat[k] += 1;
        }
        var best = 0;
        for (i = 1; i < 24; i++) if (bins[i] > bins[best]) best = i;
        // A few coloured specks on a black and white logo are not its colour.
        if (total && sat[best] / total > 0.04) { HUE[src] = { h: best * 15 + 7, s: 0.5, l: 0.5, d: 0.5 }; paintField(); }
      } catch (e) {}
    };
    img.src = src;
    return null;
  }
  var PAPERS = { sea: 1, rose: 1, ash: 1, moss: 1 };
  var plain = false;
  try { plain = localStorage.getItem('botc_grimoire_plain') === '1'; } catch (e) {}
  function paintField() {
    var th = script.theme || {}, logo = logoSrc(script.logo);
    if (logo) logoSaysName(logo, script.name);   // settled before the logo is first shown
    // The owner's own choice for the table (publish-script, "On the Grimoire") comes first.
    var c = (plain ? null : real(hexHSL((script.look || {}).color))) || real(hexHSL(th.bgColor)) || logoHue(logoSrc(script.logo)) || real(hexHSL(th.accent)) || real(hexHSL(th.panel)) ||
      (script.kind === 'edition' ? hexHSL(EDITION_COLOUR[script.id]) : null) || hexHSL('#5b2a86');
    var app = $('gm-app');
    app.style.setProperty('--gm-field', 'hsl(' + Math.round(c.h) + ',' + Math.round(Math.min(c.s, 0.6) * 100) + '%,13%)');
    /* The rest of the script's own look (publish-script, "On the Grimoire"):
       an accent for the table's gold, a tint for the tokens' paper, and the
       page's background picture under a dark veil. Typed values only, and
       each is bounded here so nothing a script sets can cost legibility:
       the accent is lifted until it reads on the dark field, the tints are
       four pale ones, the picture is always veiled. "Plain table" (menu)
       switches all of it off on this device. */
    var lk = plain ? {} : (script.look || {}), ac = real(hexHSL(lk.accent));
    ['--gm-hi', '--gm-line', '--gm-plateline'].forEach(function (v) { app.style.removeProperty(v); });
    if (ac) {
      var hs = Math.round(ac.h) + ',' + Math.round(Math.min(ac.s, 0.75) * 100) + '%,' + Math.round(Math.max(ac.l, 0.68) * 100) + '%';
      app.style.setProperty('--gm-hi', 'hsl(' + hs + ')');
      app.style.setProperty('--gm-line', 'hsla(' + hs + ',.35)');
      app.style.setProperty('--gm-plateline', 'hsla(' + hs + ',.5)');
    }
    if (PAPERS[lk.paper]) app.dataset.paper = lk.paper; else delete app.dataset.paper;
    var pic = lk.bg ? logoSrc((script.theme || {}).background) : '';
    if (pic && !FAILED[pic]) {
      if (app.dataset.pic !== pic) {
        // Decoded first, so the table never shows a half-loaded picture; one that fails is not asked for again.
        var im = new Image();
        im.onload = function () { if ((script.look || {}).bg && !plain) { app.style.setProperty('--gm-pic', 'url("' + pic.replace(/["\\]/g, '') + '")'); app.dataset.pic = pic; app.classList.add('gm-haspic'); } };
        im.onerror = function () { FAILED[pic] = true; };
        im.src = pic;
      }
    } else { app.classList.remove('gm-haspic'); delete app.dataset.pic; app.style.removeProperty('--gm-pic'); }
  }
  /* Does the logo say the name? A lettered logo stands in for the script's
     name; a picture needs the name under it. Two tests: a text reader
     (tesseract.js, loaded on first need, the picture never leaves the
     browser) looks for a word of the name in the logo, and where it finds
     none a wide logo is taken as lettering (a square one as a picture).
     Measured in a browser on the wiki's 51 readable script logos: shape
     alone is right for 30 of the 42 that say the name, both tests for 34,
     and neither claims any of the 9 that do not. The answer is kept
     per logo and name (localStorage botc_grimoire_logos). */
  var SAYS = {}, SHAPE = {}, reading = {}, queue = Promise.resolve();
  try { SAYS = JSON.parse(localStorage.getItem('botc_grimoire_logos')) || {}; } catch (e) { SAYS = {}; }
  var OCR = ROOT + 'assets/grimoire/ocr/';
  var NAME_STOP = { the: 1, of: 1, a: 1, an: 1, and: 1, in: 1, to: 1, is: 1, it: 1, 'for': 1, on: 1, at: 1, my: 1, we: 1, 'do': 1, as: 1, by: 1 };
  function words(t) { return String(t || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean); }
  function editDistance(a, b) {
    var d = [], i, j, p;
    for (j = 0; j <= b.length; j++) d.push(j);
    for (i = 1; i <= a.length; i++) {
      p = d.slice(); d[0] = i;
      for (j = 1; j <= b.length; j++) d[j] = Math.min(p[j] + 1, d[j - 1] + 1, p[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    return d[b.length];
  }
  // One word of the name, four letters or more, read whole or nearly.
  function nameIn(name, text) {
    var got = words(text), run = got.join('');
    return words(name).some(function (w) {
      if (w.length < 4 || NAME_STOP[w]) return false;
      var slack = w.length < 5 ? 0 : w.length < 8 ? 1 : 2;
      return run.indexOf(w) >= 0 || got.some(function (g) { return editDistance(w, g) <= slack; });
    });
  }
  function settle(key, src, yes) {
    SAYS[key] = yes ? 1 : 0;
    try {
      var keys = Object.keys(SAYS);
      if (keys.length > 80) keys.slice(0, keys.length - 80).forEach(function (k) { delete SAYS[k]; });
      localStorage.setItem('botc_grimoire_logos', JSON.stringify(SAYS));
    } catch (e) {}
    showName(src);
  }
  function showName(src) {
    if (logoSrc(script.logo) !== src) return;
    var el = $('gm-board').querySelector('.gm-centre.idle .gm-script'), img = $('gm-board').querySelector('.gm-logo[data-own]');
    if (el && img) el.hidden = !!script.hideTitle || logoSaysName(src, script.name);
  }
  var tess = null;
  function reader() {
    if (!tess) tess = new Promise(function (ok, no) {
      var s = document.createElement('script'); s.src = OCR + 'tesseract.min.js';
      s.onload = function () { ok(window.Tesseract); }; s.onerror = no; document.head.appendChild(s);
    }).then(function (T) {
      return T.createWorker('eng', 1, { workerPath: new URL(OCR + 'worker.min.js', location.href).href });
    });
    tess.catch(function () { tess = null; });
    return tess;
  }
  /* Tesseract wants dark letters on a light ground, and a logo may be either
     way round or cut out of nothing: so once flattened on white, once on
     black and turned over. Each read as a page, then as scattered text. */
  function sheets(img) {
    var w = img.naturalWidth, h = img.naturalHeight, k = Math.min(3, 1200 / Math.max(w, h));
    return ['#fff', '#000'].map(function (ground, n) {
      var c = document.createElement('canvas'); c.width = Math.max(1, Math.round(w * k)); c.height = Math.max(1, Math.round(h * k));
      var x = c.getContext('2d');
      x.fillStyle = ground; x.fillRect(0, 0, c.width, c.height);
      x.drawImage(img, 0, 0, c.width, c.height);
      if (n) { x.globalCompositeOperation = 'difference'; x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); }
      c.toDataURL();                       // throws here if another site's picture cannot be read
      return c;
    });
  }
  function readLogo(key, src, name, img) {
    var pages;
    try { pages = sheets(img); } catch (e) { return; }
    var conn = navigator.connection;
    if (conn && conn.saveData) return;
    var jobs = [['3', 0], ['3', 1], ['11', 0], ['11', 1]];
    reader().then(function (w) {
      var i = 0;
      function next() {
        if (i >= jobs.length) return settle(key, src, SHAPE[src]);
        var job = jobs[i++];
        return w.setParameters({ tessedit_pageseg_mode: job[0] }).then(function () { return w.recognize(pages[job[1]]); }).then(function (r) {
          return nameIn(name, r.data.text) ? settle(key, src, true) : next();
        });
      }
      // One logo at a time through the one worker.
      queue = queue.then(next, next);
      return queue;
    }).catch(function () {});
  }
  function logoSaysName(src, name) {
    var key = src + '|' + name;
    if (key in SAYS) return !!SAYS[key];
    if (!reading[key]) {
      reading[key] = 1;
      var img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = function () {
        SHAPE[src] = img.naturalWidth / img.naturalHeight >= 1.4;
        showName(src);
        (window.requestIdleCallback || setTimeout)(function () { readLogo(key, src, name, img); });
      };
      // No permission to read it: its shape is all there is to go on.
      img.onerror = function () {
        var plain = new Image();
        plain.onload = function () { SHAPE[src] = plain.naturalWidth / plain.naturalHeight >= 1.4; showName(src); };
        plain.src = src;
      };
      img.src = src;
    }
    return src in SHAPE ? SHAPE[src] : true;
  }
  var geo = { d: 90, cw: 150 };
  function measure() {
    var app = $('gm-app'), b = $('gm-board');
    app.style.height = Math.max(window.innerHeight - app.getBoundingClientRect().top - window.scrollY, 520) + 'px';
    var pw = sheet.id && wide() ? (sheet.full ? 520 : 250) : 0;
    [b, $('gm-hands')].forEach(function (el) {
      // A phone's tabs are in the top bar and the corner, not on the edges.
      var edge = $('gm-app').clientWidth <= 640 ? 4 : 27;
      el.style.right = (edge + pw) + 'px';
      el.style.left = (edge + (tray && wide() ? 100 : 0)) + 'px';
      el.style.bottom = (wide() ? 8 : 46) + 'px';
    });
    var W = b.clientWidth, H = b.clientHeight, n = Math.max(S.players.length, 1);
    var name = 20, top = 26, d = Math.min(Math.min(W, H) * 0.3, 150), rx, ry;
    // Shrink the tokens until no seat (token plus name plate) touches its
    // neighbour: side by side they need the plate's width, stacked they need
    // the token and the plate.
    for (var tries = 0; tries < 40; tries++) {
      ry = Math.max((H - d - name - top) / 2 - 10, 10);
      rx = Math.max(Math.min((W - d * 1.3) / 2 - 4, ry * 1.5), 10);
      var fits = true, ang = seatAngles(rx, ry, n);
      for (var i = 0; i < n && fits && n > 1; i++) {
        var a1 = ang[i], a2 = ang[(i + 1) % n];
        var dx = Math.abs(rx * (Math.sin(a2) - Math.sin(a1))), dy = Math.abs(ry * (Math.cos(a2) - Math.cos(a1)));
        if (dx < d * 1.12 && dy < d + name) fits = false;
      }
      if (fits || d <= 40) break;
      d *= 0.95;
    }
    geo = { W: W, H: H, d: d, rx: rx, ry: ry, ang: seatAngles(rx, ry, n), cx: W / 2, cy: (H - name + top) / 2, cw: Math.max(Math.min(2 * rx - d - 20, 360), 150), keep: [] };
    // The corner buttons (and a phone's tabs) sit over the table: nothing is put under them.
    var br = b.getBoundingClientRect();
    document.querySelectorAll('#gm-app .gm-tlbar, #gm-app .gm-tr, #gm-tabs-l, #gm-tabs-r').forEach(function (el) {
      var r = el.getBoundingClientRect();
      if (r.width) geo.keep.push({ l: r.left - br.left - 6, t: r.top - br.top - 6, r: r.right - br.left + 6, b: r.bottom - br.top + 6 });
    });
  }
  /* Where each seat sits on the oval, as an angle: spaced evenly along its
     edge, not by equal angles, which bunch seats where the oval is
     narrowest (the top and bottom on a phone, the sides on a computer). */
  function seatAngles(rx, ry, n) {
    var steps = 360, len = [0], total = 0, out = [];
    for (var k = 1; k <= steps; k++) {
      var a = 2 * Math.PI * k / steps, b = 2 * Math.PI * (k - 1) / steps;
      total += Math.hypot(rx * (Math.sin(a) - Math.sin(b)), ry * (Math.cos(a) - Math.cos(b)));
      len.push(total);
    }
    for (var i = 0, j = 0; i < n; i++) {
      var want = total * i / n;
      while (j < steps && len[j + 1] < want) j++;
      var f = len[j + 1] > len[j] ? (want - len[j]) / (len[j + 1] - len[j]) : 0;
      out.push(2 * Math.PI * (j + f) / steps);
    }
    return out;
  }
  // Seat 1 is at twelve o'clock; the rest follow clockwise.
  function seatXY(i) {
    var a = geo.ang && geo.ang.length === S.players.length ? geo.ang[i] : 2 * Math.PI * i / Math.max(S.players.length, 1);
    return { x: geo.cx + geo.rx * Math.sin(a), y: geo.cy - geo.ry * Math.cos(a) };
  }
  function hasRoles() { return S.players.some(function (p) { return p.role; }); }
  function phaseName() {
    if (S.isNight) return S.day <= 1 ? 'First Night' : 'Night ' + S.day;
    return !S.day ? 'Setup' : S.day === 1 ? 'First Day' : 'Day ' + S.day;
  }
  // The seats a vote's clock hand passes, in order: it ends on the nominee.
  function sweepOrder() {
    var n = S.players.length, out = [];
    for (var k = 1; k <= n; k++) out.push((S.nomination[1] + k) % n);
    return out;
  }
  function centreHTML() {
    var n = S.players.length, t = L.teams(S.players);
    if (pending && !S.players[pending.from]) pending = null;
    if (pending) {
      var who = '<b data-user-content>' + esc(S.players[pending.from].name) + '</b>';
      return { busy: true, key: 'p' + pending.kind + pending.from + (pending.left || ''), html: '<p class="gm-prompt">' + (pending.kind === 'give' ? 'Who does ' + who + ' pick? <span data-user-content>' + esc(pending.name) + '</span>' + (pending.left > 1 ? ' (' + pending.left + ' left)' : '') +
          (pending.say ? '<br><span class="gm-say" data-user-content>' + esc(pending.say) + '</span>' : '')
        : pending.kind === 'nominate' ? 'Who does ' + who + ' nominate?'
        : pending.kind === 'move' ? 'Move ' + who + ' to which seat?' : 'Swap ' + who + ' with whom?') + '</p>' +
        (pending.kind === 'nominate' && today('ak', S.players[pending.from].k) ? '<p class="gm-aside">Has already nominated today.</p>' : '') +
        '<div class="gm-acts">' + btn('cancel', 'Cancel') + '</div>' };
    }
    if (S.nomination) {
      var a = S.players[S.nomination[0]], b = S.players[S.nomination[1]];
      var count = L.voters(S.players, S.votes, S.nomination[1]).length, need = L.majority(S.players, b);
      var exile = b.role && b.role.team === 'traveller';
      var marked = S.marked === S.nomination[1];
      return { busy: true, key: 'v' + S.nomination.join('-'), html: '<h2 class="gm-title">' + (exile ? 'Exile' : 'Execution') + '</h2>' +
        '<p class="gm-prompt"><b data-user-content>' + esc(a.name) + '</b> nominates <b data-user-content>' + esc(b.name) + '</b>.<br>Majority is ' +
        need + (need === 1 ? ' vote.' : ' votes.') + '</p>' +
        (!exile && today('bk', b.k) ? '<p class="gm-aside">Already nominated today.</p>' : '') +
        (sweep && sweep.n ? '<div class="gm-big gm-three" data-key="c' + sweep.n + '">' + sweep.n + '</div>'
          : '<div class="gm-big' + (count >= need ? ' pass' : '') + '" data-key="n' + count + '">' + count + (count === 1 ? ' vote' : ' votes') + '</div>') +
        // One pip per vote the majority needs, filled as hands go up.
        '<div class="gm-pips' + (count >= need ? ' pass' : '') + '" aria-hidden="true">' + Array.apply(null, Array(Math.min(Math.max(need, count), 24))).map(function (_, k) {
          return '<i class="' + (k < count ? 'on' : '') + (k >= need ? ' over' : '') + '"></i>';
        }).join('') + '</div>' +
        (sweep ? '' : '<button type="button" class="gm-speed" data-act="votespeed" title="Change the speed">' + SPEEDS[speed][1] + '</button>') +
        '<div class="gm-acts">' + (!sweep ? btn('startvote', 'Start', 'gm-gold')
          : (sweep.done ? '' : btn('pausevote', sweep.paused ? 'Resume' : 'Pause', sweep.paused ? 'gm-gold' : 'gm-purple')) + btn('resetvote', 'Reset', sweep.done ? 'gm-purple' : '')) +
        (exile ? '' : btn('block', marked ? 'Unmark' : 'Mark', 'gm-purple' + (marked ? ' on' : ''), ' aria-pressed="' + marked + '"')) +
        btn('finish', 'Close', sweep && sweep.done ? 'gm-gold' : '') + btn('novote', 'Cancel') + '</div>' };
    }
    if (!S.isPublic && !S.day && !S.isNight && !hasRoles()) {
      var enough = L.nonTravellers(S.players) >= 5;
      return { busy: true, key: 'setup', html: '<h2 class="gm-title" data-user-content>' + esc(script.name) + '</h2>' +
        '<p class="gm-prompt">' + (!n ? 'Add a seat for each player.' : !enough ? n + (n === 1 ? ' seat. ' : ' seats. ') + 'A game needs at least 5.'
          : n + ' seats. Deal the characters when everyone is here.') + '</p><div class="gm-acts">' +
        (enough ? btn('assign', 'Assign characters', 'gm-gold') + btn('add', 'Add seat', 'gm-purple') : btn('add', 'Add seat', 'gm-gold')) +
        (n > 2 ? btn('x-shuffle', 'Shuffle seats', enough ? '' : 'gm-purple') : '') + (n ? btn('x-clear', 'Clear all') : '') + '</div>' };
    }
    // Idle: the script's own logo, or the wiki's with the script's name under it.
    var mine = logoSrc(script.logo);
    if (FAILED[mine]) mine = '';
    // Lettered, it stands in for the name. The owner's own tick (publish-script's
    // "Hide the script name", hideTitle) settles it; otherwise the logo is read.
    var says = mine && (script.hideTitle || logoSaysName(mine, script.name));
    var own = mine || (script.kind === 'edition' && EDITION_LOGO[script.id] ? ART + EDITION_LOGO[script.id] : '');
    return { busy: false, key: 'idle-' + esc(script.kind + (script.slug || script.id || '') + script.name).replace(/[^\w-]/g, ''), art: !!own, html: (own ? '<img class="gm-logo" src="' + esc(own) + '" alt="' + (mine ? esc(script.name) : '') + '"' + (mine ? ' data-own="1"' : '') + '>' : '') +
      '<div class="gm-script" data-user-content' + (says ? ' hidden' : '') + '>' + esc(script.name) + '</div>' +
      (script.author ? '<div class="gm-by" data-user-content>by ' + esc(script.author) + '</div>' : '') +
      '<div class="gm-flo"><img src="' + ART + 'flourish-v2.webp" alt=""></div>' +
      // The counts: one number per team, in the team's colour.
      (t.enough ? '<div class="gm-comp">' + [['townsfolk', 'Townsfolk', 'Townsfolk'], ['outsider', 'Outsider', 'Outsiders'], ['minion', 'Minion', 'Minions'],
        ['demon', 'Demon', 'Demons'], ['traveller', 'Traveller', 'Travellers']].map(function (c) {
        var k = t[c[0]];
        return c[0] === 'traveller' && !k ? '' : '<span class="gm-ct gm-c-' + c[0] + '" title="' + k + ' ' + (k === 1 ? c[1] : c[2]) + '"><b data-key="' + k + '">' + k + '</b></span>';
      }).join('') + '</div>' : '') };
  }
  var held = false;                // a redraw asked for while a seat is being dragged
  var centreEl = null, centreRO = null, centreH = 0, centreW = 0;  // the middle of the table, as last measured
  // How wide what the middle holds actually is: a resting panel is only its
  // logo, name and counts, narrower than the box they sit in.
  // What the middle actually holds: its width, and a box round each piece
  // (the logo, the name, the flourish, the counts), measured from the
  // middle's own centre, so reminders can use the corners beside them.
  var centreRects = null, plateW = {}, plateRedraw = false;  // plateW: each seat's name plate width, by key
  function centreParts(el) {
    if (el.classList.contains('busy')) return { w: el.offsetWidth, rects: null };
    var er = el.getBoundingClientRect(), W = el.offsetWidth, H = el.offsetHeight;
    var sx = er.width ? W / er.width : 1, sy = er.height ? H / er.height : 1, w = 0, rects = [];
    Array.prototype.forEach.call(el.children, function (c) {
      if (c.hidden || !c.offsetHeight) return;
      var r;
      if (/^(IMG)$/.test(c.tagName) || getComputedStyle(c).display.indexOf('inline') === 0) r = c.getBoundingClientRect();
      else { var rg = document.createRange(); rg.selectNodeContents(c); r = rg.getBoundingClientRect(); }
      if (!r.width || !r.height) return;
      w = Math.max(w, r.width * sx);
      rects.push({ l: (r.left - er.left) * sx - W / 2, r: (r.right - er.left) * sx - W / 2, t: (r.top - er.top) * sy - H / 2, b: (r.bottom - er.top) * sy - H / 2 });
    });
    return { w: w ? Math.min(w, W) : W, rects: rects.length ? rects : null };
  }
  function drawBoard() {
    if (drag && drag.on) { held = true; return; }
    held = false;
    measure();
    var order = L.nightOrder(S.players, S.fabled);
    var grim = !S.isPublic;
    var nominee = S.nomination ? S.players[S.nomination[1]] : null;
    var passed = {}, wakes = grim ? nightStep() : null, lit = hoverRole ? litSeats(hoverRole) : null;
    if (sweeping() && S.nomination) sweepOrder().forEach(function (i, k) { if (k < sweep.k) passed[i] = true; });
    var html = '';
    // Reminders already placed for earlier seats: a run stops short of them.
    var placed = [];
    S.players.forEach(function (p, i) {
      var at = seatXY(i), n = order.get(p);
      var cls = ['gm-seat'], state = [];
      if (p.isDead) { cls.push('dead'); state.push(p.isVoteless ? 'dead without vote' : 'dead with vote'); }
      if (S.marked === i) { cls.push('marked'); state.push('marked'); }
      if (pending && pending.from === i) cls.push('from');
      if (wakes && wakes.players && wakes.players.indexOf(p) >= 0 && !p.isDead) cls.push('wake');
      if (lit && lit.indexOf(p) >= 0) cls.push('lit');
      if (S.nomination) {
        if (S.votes[i]) cls.push('hand');
        if (S.nomination[1] === i) cls.push('nominee');
        if (!L.canVote(p, nominee)) cls.push('cantvote');
        if (sweeping() && sweepOrder()[sweep.k] === i) cls.push('swept');
      }
      var label = esc(p.name) + (state.length ? ', ' + state.join(', ') : '');
      html += '<div class="' + cls.join(' ') + '" data-key="s' + p.k + '" style="left:' + at.x.toFixed(1) + 'px;top:' + at.y.toFixed(1) +
        'px;width:' + geo.d.toFixed(1) + 'px;--d:' + geo.d.toFixed(1) + 'px" data-i="' + i + '">' +
        '<button type="button" class="gm-token" data-act="token" data-i="' + i + '" aria-label="' + label + '"' +
        (state.length ? ' title="' + state.join(', ') + '"' : '') + '>' + tokenHTML(p.role, !grim) +
        (S.marked === i ? '<span class="gm-badge gm-b-mark" data-key="mark">' + ICON.skull + '</span>' : '') +
        (grim && p.note ? '<span class="gm-badge gm-b-note" data-key="note">' + MI.rename + '</span>' : '') +
        (S.nomination && S.votes[i] ? '<span class="gm-badge gm-b-hand" data-key="hand">' + ICON.hand + '</span>'
          : passed[i] && i !== S.nomination[1] ? '<span class="gm-badge gm-b-miss" data-key="miss">' + ICON.cross + '</span>' : '') +
        '</button>' +
        '<button type="button" class="gm-shroud" data-act="shroud" data-i="' + i + '" aria-label="' +
        (p.isDead ? (S.isPublic && !p.isVoteless ? 'Vote token used' : 'Bring back to life') : 'Mark as dead') + '" title="' +
        (p.isDead ? (p.isVoteless ? 'dead without vote' : 'dead with vote') : 'Mark as dead') + '"><i></i>' +
        (p.isDead && !p.isVoteless ? '<b></b>' : '') +
        (grim && causes && p.isDead && p.cause ? '<em class="gm-cause" data-key="cause" title="Died to the ' + esc(p.cause.name) + '">' + iconImg(p.cause, 'gm-cicon') + '</em>' : '') + '</button>' +
        (grim && S.numbers && n.first ? '<span class="gm-n gm-n1" data-key="n1" title="First night">' + n.first + '</span>' : '') +
        (grim && S.numbers && n.other ? '<span class="gm-n gm-n2" data-key="n2" title="Other nights">' + n.other + '</span>' : '') +
        '<button type="button" class="gm-name" data-act="seat" data-i="' + i + '" aria-label="Rename ' + esc(p.name) + '"><span class="gm-plate"><span data-user-content>' + esc(p.name) + '</span>' +
        (p.pronouns ? '<small data-user-content>' + esc(p.pronouns) + '</small>' : '') + '</span></button></div>';
      if (!grim) return;
      // Reminders run from the token towards the middle of the table.
      var dx = geo.cx - at.x, dy = geo.cy - at.y, len = Math.sqrt(dx * dx + dy * dy) || 1;
      var count = p.reminders.length, full = Math.max(geo.d * 0.56, Math.min(40, geo.d * 0.8));
      var ca = centreW ? centreW / 2 + 8 : geo.cw / 2, cb = centreH ? centreH / 2 + 8 : Math.min(geo.H * 0.17, 135);
      // Where a run of reminders of size rs would go, and how much room it
      // has. Towards the middle it stops at the centre block (the logo, the
      // counts, a vote); straight up or down it stops at the next seat.
      function plan(vertical, rs) {
        var ux = dx / len, uy = dy / len, limit;
        if (vertical) {
          ux = 0; uy = dy < -geo.d / 2 ? -1 : 1;
          limit = uy > 0 ? geo.H - at.y : at.y;
          S.players.forEach(function (q, j) {
            var o = seatXY(j), gap = (o.y - at.y) * uy;
            if (j !== i && gap > 0 && Math.abs(o.x - at.x) < geo.d / 2 + rs / 2) limit = Math.min(limit, gap - geo.d / 2 - (uy > 0 ? 14 : 32));
          });
          if (Math.abs(at.x - geo.cx) < ca + rs / 2 && (geo.cy - at.y) * uy > 0) limit = Math.min(limit, Math.abs(geo.cy - at.y) - cb);
        } else {
          limit = len - Math.min(ux ? ca / Math.abs(ux) : 1e9, uy ? cb / Math.abs(uy) : 1e9);
        }
        // Another seat's reminders in the way end the run before them.
        placed.forEach(function (q) {
          var qx = q.x - at.x, qy = q.y - at.y, along = qx * ux + qy * uy, off = Math.abs(qx * uy - qy * ux), gap = rs / 2 + q.r + 2;
          if (along > 0 && off < gap) limit = Math.min(limit, along - Math.sqrt(gap * gap - off * off) + rs / 2);
        });
        // Close to the token; heading down, it starts just below the name plate.
        var start = geo.d * 0.46 + rs * 0.5 + Math.max(uy, 0) * 14;
        // Heading up past a wake-order number, it starts clear of that too.
        if (S.numbers) [n.first ? -1 : 0, n.other ? 1 : 0].forEach(function (side) {
          if (!side) return;
          var nx = side * (geo.d / 2 - 4), ny = -(geo.d / 2 - 10);
          for (var g = 0; g < 16; g++) {
            var ex = ux * start - nx, ey = uy * start - ny;
            if (Math.sqrt(ex * ex + ey * ey) >= rs / 2 + 19) break;
            start += 4;
          }
        });
        return { ux: ux, uy: uy, rs: rs, start: start, room: limit - start - rs * 0.5 };
      }
      function fits(a) { return a.room >= a.rs * 1.04 * Math.max(count - 1, 0); }
      // Full size towards the middle if they fit, else full size up or down,
      // else smaller, and only then overlapping.
      var run = plan(false, full), pts = null;
      // A straight run to the middle too short: first look for a clear spot
      // still facing the middle (at an angle, or side by side) before going
      // up or down past the token.
      if (count && !fits(run)) pts = clearRun(true);
      if (!pts && !fits(run)) {
        var alt = plan(true, full);
        if (fits(alt)) run = alt;
        else {
          var vert = alt.room > run.room;
          for (var sz = 0.95; sz >= 0.6 && !fits(run); sz -= 0.05) run = plan(vert, Math.max(full * sz, Math.min(36, full)));
        }
      }
      var ux = run.ux, uy = run.uy, rs = run.rs, start = run.start, addAt;
      // Too little room for a straight run: set them side by side, or at
      // another angle, wherever every one of them is clear, before they
      // are allowed to overlap.
      if (!pts && count && !fits(run)) pts = clearRun();
      var step = rs * 1.04, z0 = false;
      if (pts) { rs = pts.rs; addAt = pts.add; z0 = !!pts.lap; uy = pts.uy; pts = pts.pts; }
      else {
        if (count > 1 && !fits(run)) { step = Math.max(run.room / (count - 1), rs * 0.45); z0 = true; }
        pts = [];
        for (var q = 0; q < count; q++) pts.push({ x: at.x + ux * (start + step * q), y: at.y + uy * (start + step * q) });
        var t = Math.min(start + step * (count - 1) + rs * 0.8, start + Math.max(run.room, step * (count - 1)) + rs * 0.3);
        if (!count) t = start;
        addAt = { x: at.x + ux * t, y: at.y + uy * t };
      }
      pts.forEach(function (pt) { placed.push({ x: pt.x, y: pt.y, r: rs / 2 }); });
      // Is a reminder of radius r at x, y clear of everything on the table?
      function blocked(x, y, r) {
        if (x - r < 0 || x + r > geo.W || y - r < 0 || y + r > geo.H) return true;
        if (centreRects) {
          for (var cr = 0; cr < centreRects.length; cr++) {
            var b = centreRects[cr];
            if (x + r > geo.cx + b.l - 6 && x - r < geo.cx + b.r + 6 && y + r > geo.cy + b.t - 6 && y - r < geo.cy + b.b + 6) return true;
          }
        } else if (Math.abs(x - geo.cx) < ca + r && Math.abs(y - geo.cy) < cb + r) return true;
        for (var c = 0; c < geo.keep.length; c++) { var e = geo.keep[c]; if (x + r > e.l && x - r < e.r && y + r > e.t && y - r < e.b) return true; }
        for (var j = 0; j < S.players.length; j++) {
          var o = seatXY(j), ex = x - o.x, ey = y - o.y;
          if (ex * ex + ey * ey < Math.pow(geo.d / 2 + r + 1, 2)) return true;
          // The name plate under the token, about as wide as the name.
          if (Math.abs(ex) < plateHalf(j) + r && ey + r > geo.d / 2 - 6 && ey - r < geo.d / 2 + 14) return true;
          // Its wake-order numbers.
          var nj = S.numbers && order.get(S.players[j]);
          if (nj) for (var side = -1; side <= 1; side += 2) {
            if (!(side < 0 ? nj.first : nj.other)) continue;
            var nx = ex - side * (geo.d / 2 - 4), ny = ey + (geo.d / 2 - 10);
            if (nx * nx + ny * ny < Math.pow(r + 15, 2)) return true;
          }
        }
        for (var m = 0; m < placed.length; m++) {
          var qx = x - placed[m].x, qy = y - placed[m].y;
          if (qx * qx + qy * qy < Math.pow(placed[m].r + r + 1, 2)) return true;
        }
        return false;
      }
      // Half the width of a seat's name plate, from the length of the name.
      function plateHalf(j) {
        var seen = plateW[S.players[j].k];
        if (seen) return seen / 2 + 2;
        var px = geo.W <= 640 ? 6.6 : 8.2;
        return Math.max(Math.min(geo.d * 1.6, String(S.players[j].name || '').length * px + 14) / 2, 14);
      }
      // near: only directions facing the middle, near full size, no overlap.
      function clearRun(near) {
        var bx = dx / len, by = dy / len, dirs = [];
        (near ? [0, 25, -25, 50, -50] : [0, 25, -25, 50, -50, 75, -75, 100, -100]).forEach(function (deg) {
          var a = deg * Math.PI / 180;
          dirs.push([bx * Math.cos(a) - by * Math.sin(a), bx * Math.sin(a) + by * Math.cos(a)]);
        });
        if (!near) dirs.push([0, -1], [0, 1]);
        for (var sz = 1; sz >= (near ? 0.8 : 0.5); sz -= 0.1) {
          var r2 = Math.max(full * sz, Math.min(count > 1 ? 30 : 24, full));
          for (var wide = 1; wide <= Math.min(count, 3); wide++) for (var d = 0; d < dirs.length; d++) {
            var got = layout(dirs[d][0], dirs[d][1], r2, wide, 1.04);
            if (got) return got;
          }
        }
        if (near) return null;
        // No straight run anywhere: pick free spots one at a time, as close
        // to the token as they come, keeping to the side facing the middle.
        for (var sc = Math.min(Math.max(full * 0.75, 30), full); sc >= 20; sc -= 4) {
          var got2 = scatter(sc);
          if (got2) return got2;
        }
        // Nowhere clear for all of them: they overlap each other, but in a
        // clear spot, never over another seat.
        for (var tight = 0.8; tight >= 0.45; tight -= 0.175) for (var e = 0; e < dirs.length; e++) {
          var lap = layout(dirs[e][0], dirs[e][1], Math.min(30, full), 1, tight);
          if (lap) { lap.lap = true; return lap; }
        }
        return null;
      }
      function scatter(r2) {
        var bx = dx / len, by = dy / len, reach = geo.d * 1.7, cand = [], picks = [];
        for (var gx = -reach; gx <= reach; gx += 4) for (var gy = -reach; gy <= reach; gy += 4) {
          var dist = Math.sqrt(gx * gx + gy * gy);
          if (dist > reach || dist < geo.d / 2) continue;
          // Distance from the token, plus a cost for facing away from the middle.
          cand.push({ x: at.x + gx, y: at.y + gy, s: dist + (1 - (gx * bx + gy * by) / dist) * geo.d * 0.35 });
        }
        cand.sort(function (a, b) { return a.s - b.s; });
        for (var c2 = 0; c2 < cand.length && picks.length < count; c2++) {
          if (blocked(cand[c2].x, cand[c2].y, r2 / 2)) continue;
          picks.push(cand[c2]);
          placed.push({ x: cand[c2].x, y: cand[c2].y, r: r2 / 2 });
        }
        placed.length -= picks.length;
        if (picks.length < count) return null;
        var last = picks[picks.length - 1], ax = last.x - at.x, ay = last.y - at.y, al = Math.sqrt(ax * ax + ay * ay) || 1;
        return { rs: r2, pts: picks.map(function (q) { return { x: q.x, y: q.y }; }), add: { x: last.x + ax / al * r2 * 0.8, y: last.y + ay / al * r2 * 0.8 }, uy: ay / al };
      }
      // count reminders in rows of `wide` along direction (vx, vy), pushed
      // out from the token until the first row is clear of it.
      function layout(vx, vy, r2, wide, gap) {
        var px = -vy, py = vx, h = r2 * 0.53, rows = Math.ceil(count / wide);
        function row(t, k) {
          var inRow = Math.min(wide, count - k), out = [];
          for (var s = 0; s < inRow; s++) {
            var off = (s - (inRow - 1) / 2) * h * 2;
            out.push({ x: at.x + vx * t + px * off, y: at.y + vy * t + py * off });
          }
          return out;
        }
        var t0 = geo.d * (wide > 1 ? 0.3 : 0.4);
        for (var g = 0; g < 14; g++, t0 += 4) {
          if (!row(t0, 0).some(function (q) { return blocked(q.x, q.y, r2 / 2); })) break;
        }
        if (g === 14) return null;
        var all = [];
        for (var k = 0; k < rows; k++) all = all.concat(row(t0 + r2 * gap * k, k * wide));
        if (all.some(function (q) { return blocked(q.x, q.y, r2 / 2); })) return null;
        var ta = t0 + r2 * gap * (rows - 1) + r2 * 0.8;
        return { rs: r2, pts: all, add: { x: at.x + vx * ta, y: at.y + vy * ta }, uy: vy };
      }
      function spot(k, w) {
        var pt = k === count ? addAt : pts[k];
        // Overlapping ones are stacked so that each keeps its name showing.
        var z = k === count || !z0 ? 2 : 2 + (uy > 0.3 ? count - k : k) / 100;
        return 'left:' + pt.x.toFixed(1) + 'px;top:' + pt.y.toFixed(1) + 'px;width:' + w.toFixed(1) + 'px;font-size:' +
          Math.max(w * 0.17, 6.5).toFixed(1) + 'px;z-index:' + Math.round(z * 100);
      }
      html += p.reminders.map(function (rem, k) {
        return '<button type="button" class="gm-rem" data-key="r' + rem.k + '" style="' + spot(k, rs) + '" data-act="rem" data-i="' + i + '" data-k="' + k +
          '" title="Remove" aria-label="Remove reminder ' + esc(rem.name) + '">' + reminderFace(rem) + '</button>';
      }).join('');
      html += '<button type="button" class="gm-rem gm-rem-add' + (i === hot ? ' near' : '') + '" data-key="a' + p.k + '" style="' + spot(p.reminders.length, rs * 0.56) + '" data-act="addrem" data-i="' + i +
        '" aria-label="Add a reminder to ' + esc(p.name) + '" title="Add a reminder">' + ICON.plus + '</button>';
    });
    var c = centreHTML();
    // The wiki's logo as line art, faint, behind everything on the table.
    html += '<img class="gm-lines" data-key="lines" src="' + WIKI_LOGO + '" alt="" style="left:' + geo.cx.toFixed(1) + 'px;top:' + geo.cy.toFixed(1) + 'px"' + (c.art ? ' hidden' : '') + '>';
    var cw = geo.cw;
    html += '<div class="gm-centre ' + (c.busy ? 'busy' : 'idle') + '" data-key="c-' + c.key + '" style="left:' + geo.cx.toFixed(1) + 'px;top:' + geo.cy.toFixed(1) +
      'px;width:' + cw.toFixed(0) + 'px">' + c.html + '</div>';
    var fresh = morph($('gm-board'), html, true);
    // Name plates as drawn: a long name runs past its token, and reminders
    // keep clear of the plate, so a change in a plate's width lays them out again.
    var platesMoved = false;
    S.players.forEach(function (p) {
      var pl = $('gm-board').querySelector(':scope > [data-key="s' + p.k + '"] .gm-plate');
      var w = pl ? pl.offsetWidth : 0;
      if (w && Math.abs(w - (plateW[p.k] || 0)) > 3) { plateW[p.k] = w; platesMoved = true; }
    });
    if (platesMoved && !plateRedraw) { plateRedraw = true; requestAnimationFrame(function () { drawBoard(); plateRedraw = false; }); }
    // The middle of the table is only as tall as what is in it; reminders
    // run up to its edge, so a change in its height (a vote opening, the
    // logo loading) lays them out again.
    var ce = $('gm-board').querySelector(':scope > .gm-centre:not([data-gone])');
    if (window.ResizeObserver && ce && ce !== centreEl) {
      centreEl = ce;
      centreRO = centreRO || new ResizeObserver(function () {
        var h = centreEl && centreEl.isConnected ? centreEl.offsetHeight : 0, cp = h ? centreParts(centreEl) : null;
        if (!cp) return;
        var moved = Math.abs(h - centreH) > 6 || Math.abs(cp.w - centreW) > 6 || !centreRects !== !cp.rects ||
          (cp.rects && centreRects && (cp.rects.length !== centreRects.length || cp.rects.some(function (q, k) {
            var o = centreRects[k]; return Math.abs(q.l - o.l) + Math.abs(q.r - o.r) + Math.abs(q.t - o.t) + Math.abs(q.b - o.b) > 12;
          })));
        if (moved) { centreH = h; centreW = cp.w; centreRects = cp.rects; drawBoard(); }
      });
      centreRO.disconnect();
      centreRO.observe(ce);
    }
    fresh = fresh.concat(drawHands());
    drawLinks();
    $('gm-app').classList.toggle('gm-night', S.isNight);
    $('gm-app').classList.toggle('gm-aim', !!pending || !!S.nomination);
    $('gm-app').classList.toggle('gm-choose', !!pending);
    arrive(fresh);
    react();
    clearTimeout(tidy.timer);
    tidy.timer = setTimeout(tidy, 900);
  }
  /* Redraws only ever add to the table, so after moves and swaps the order
     of the elements is not the order of the seats, which is the order the
     Tab key and a screen reader follow. Once things have settled, put them
     back in seat order, where the browser can move an element without
     restarting it (moveBefore). */
  function tidy() {
    var board = $('gm-board');
    if (!board.moveBefore || (drag && drag.on)) return;
    var want = [];
    S.players.forEach(function (p) {
      ['s' + p.k].concat(p.reminders.map(function (r) { return 'r' + r.k; }), 'a' + p.k).forEach(function (k) {
        var el = board.querySelector(':scope > [data-key="' + k + '"]:not([data-gone])');
        if (el) want.push(el);
      });
    });
    var at = board.firstElementChild;
    want.forEach(function (el) {
      while (at && at.hasAttribute('data-gone')) at = at.nextElementSibling;
      if (el === at) { at = at.nextElementSibling; return; }
      try { board.moveBefore(el, at); } catch (e) {}
    });
  }
  /* What came onto the table this draw makes an entrance: seats one after
     another round the circle when several arrive together (the first draw,
     a shuffle that brings a game back), a reminder dropped onto the table,
     the centre panel and the clock hands. */
  var firstDraw = true;
  function arrive(fresh) {
    var seats = fresh.filter(function (el) { return el.classList.contains('gm-seat'); });
    var many = seats.length > 2;
    seats.sort(function (a, b) { return +a.dataset.i - +b.dataset.i; }).forEach(function (el, n) {
      fx(el, [{ opacity: 0, scale: '0.4' }, { opacity: 1, scale: '1.06', offset: 0.7 }, { opacity: 1, scale: '1' }],
        { duration: 520, delay: many ? 120 + n * 55 : 0, fill: 'backwards' });
    });
    fresh.forEach(function (el) {
      var c = el.classList;
      if (c.contains('gm-rem') && !c.contains('gm-rem-add')) {
        fx(el, [{ opacity: 0, scale: '1.8', translate: '0 -24px' }, { opacity: 1, scale: '0.92', translate: '0 0', offset: 0.75 }, { opacity: 1, scale: '1', translate: '0 0' }],
          { duration: 420, delay: firstDraw ? 500 : 0, fill: 'backwards' });
      } else if (c.contains('gm-centre')) {
        fx(el, [{ opacity: 0, scale: '0.9' }, { opacity: 1, scale: '1' }], { duration: 380, delay: firstDraw ? 250 : 120, fill: 'backwards' });
      } else if (c.contains('gm-lines')) {
        fx(el, [{ opacity: 0 }, { opacity: getComputedStyle(el).opacity }], { duration: 1400, easing: 'ease-out' });
      } else if (c.contains('gm-hand')) {
        fx(el, [{ opacity: 0, scale: '0.2' }, { opacity: 1, scale: '1' }], { duration: 600, delay: 150, fill: 'backwards' });
      }
    });
    firstDraw = false;
  }
  /* What changed on a seat since the last draw, played on the seat that is
     already there: a token turned over to its new character (one after
     another round the table when characters are dealt), the shroud falling
     on a death, a glow on a player brought back. */
  var was = {}, wasPublic = null;
  function react() {
    var now = {}, turned = 0, board = $('gm-board');
    S.players.forEach(function (p) {
      var st = { role: p.role ? p.role.id : '', dead: p.isDead }, before = was[p.k];
      now[p.k] = st;
      if (!before) return;
      var seat = board.querySelector('.gm-seat[data-key="s' + p.k + '"]');
      if (!seat || seat.hasAttribute('data-gone')) return;
      var token = seat.querySelector('.gm-token');
      if (before.role !== st.role || (wasPublic !== null && wasPublic !== S.isPublic)) {
        // The face turns over on the blank disc, which stays put.
        var d = Math.min(turned++, 20) * 70;
        fx(token.querySelector('.gm-tface'), [{ transform: 'perspective(600px) rotateY(90deg)', filter: 'brightness(1.5)' },
          { transform: 'perspective(600px) rotateY(0deg)', filter: 'brightness(1)' }], { duration: 460, delay: d, fill: 'backwards' });
        fx(token, [{ scale: '1' }, { scale: '1.07', offset: 0.5 }, { scale: '1' }], { duration: 460, delay: d });
      }
      if (!before.dead && st.dead) {
        fx(seat.querySelector('.gm-shroud i'), [{ opacity: 0, translate: '0 -60%', scale: '1.3' }, { opacity: 1, translate: '0 6%', scale: '1', offset: 0.65 },
          { opacity: 1, translate: '0 -3%', offset: 0.85 }, { opacity: 1, translate: '0 0' }], { duration: 620, easing: 'ease-out' });
        fx(token, [{ scale: '1' }, { scale: '0.9', offset: 0.45 }, { scale: '1' }], { duration: 500, delay: 200 });
      } else if (before.dead && !st.dead) {
        fx(token, [{ scale: '0.9', filter: 'brightness(1.8) drop-shadow(0 0 14px #ffe29a)' }, { scale: '1.06', offset: 0.5 }, { scale: '1' }], { duration: 650 });
      }
    });
    was = now; wasPublic = S.isPublic;
    // A vote that reaches the majority: the panel flares gold.
    var pass = '';
    if (S.nomination) {
      var nominee = S.players[S.nomination[1]];
      if (L.voters(S.players, S.votes, S.nomination[1]).length >= L.majority(S.players, nominee)) pass = S.nomination.join('-');
    }
    if (pass && pass !== wasPass) {
      fx(board.querySelector('.gm-centre:not([data-gone])'), [{ boxShadow: '0 0 0 0 #ffc240' }, { boxShadow: '0 0 34px 8px #ffc240', offset: 0.3 }, { boxShadow: '0 2px 20px 1px rgba(16,6,28,.6)' }], { duration: 900, easing: 'ease-out' });
    }
    wasPass = pass;
  }
  var wasPass = '';
  /* A vote's hands stand round the centre panel, ring towards it: the
     short one points at the nominee; the long one at the nominator, and
     goes round the seats once the vote is started. They are a layer of
     their own (#gm-hands) so the panel can be measured before they are
     placed, and they turn the short way round to each new seat. */
  var handDeg = {};
  /* Who affects whom: a thin line from the seat holding a character to
     each seat holding one of its reminders, ending in a dot. Off unless
     asked for: pointing at a seat shows that seat's lines, and "Show
     effect lines" (menu) shows them all. Never in the Town Square,
     never during a vote. Under the tokens, and it takes no clicks. */
  var links = false, linksOff = false, linkSeat = -1;
  try { links = localStorage.getItem('botc_grimoire_links') === '1'; linksOff = localStorage.getItem('botc_grimoire_links') === '0'; } catch (e) {}
  // A colour of its own for each character on the script, spread round the
  // wheel so two characters in one game are told apart.
  function linkHue(id) {
    var k = script.roles.indexOf(byId[id]);
    if (k < 0) { k = 0; for (var c = 0; c < id.length; c++) k = (k * 31 + id.charCodeAt(c)) % 997; }
    return Math.round((k * 137.508) % 360);
  }
  function linkPairs() {
    var out = [];
    S.players.forEach(function (p, j) {
      var seen = {};
      p.reminders.forEach(function (r) {
        if (!byId[r.role] || seen[r.role]) return;
        seen[r.role] = true;
        S.players.forEach(function (q, i) { if (i !== j && q.role && q.role.id === r.role) out.push([i, j, r.role]); });
      });
    });
    return out;
  }
  function drawLinks() {
    var layer = $('gm-links');
    if (!layer) return;
    var html = '';
    if (!S.isPublic && !S.nomination && !linksOff && (links || linkSeat >= 0) && geo.d) {
      linkPairs().forEach(function (pr) {
        var near = pr[0] === linkSeat || pr[1] === linkSeat;
        if (!links && !near) return;
        var a = seatXY(pr[0]), b = seatXY(pr[1]);
        var dx = b.x - a.x, dy = b.y - a.y, len = Math.sqrt(dx * dx + dy * dy) || 1, r = geo.d / 2 + 4;
        if (len < r * 2 + 6) return;
        var x1 = a.x + dx / len * r, y1 = a.y + dy / len * r, x2 = b.x - dx / len * r, y2 = b.y - dy / len * r;
        // A slight bow towards the middle, so two lines along one edge part.
        var mx = (x1 + x2) / 2 + (geo.cx - (x1 + x2) / 2) * 0.12, my = (y1 + y2) / 2 + (geo.cy - (y1 + y2) / 2) * 0.12;
        var tint = ' style="--lc:hsl(' + linkHue(pr[2]) + ' 85% 70%)"';
        html += '<path' + tint + (near ? ' class="near"' : '') + ' d="M' + x1.toFixed(1) + ' ' + y1.toFixed(1) + ' Q' + mx.toFixed(1) + ' ' + my.toFixed(1) + ' ' + x2.toFixed(1) + ' ' + y2.toFixed(1) + '"/>' +
          '<circle' + tint + (near ? ' class="near"' : '') + ' cx="' + x2.toFixed(1) + '" cy="' + y2.toFixed(1) + '" r="3"/>';
      });
    }
    if (layer.innerHTML !== html) layer.innerHTML = html;
  }
  function drawHands() {
    var layer = $('gm-hands'), hands = '';
    if (S.nomination && S.players.length) {
      var box = $('gm-board').querySelector('.gm-centre:not([data-gone])');
      var bw = box.offsetWidth / 2 + 10, bh = box.offsetHeight / 2 + 10;
      [['short', S.nomination[1], 0.7], ['long', sweeping() ? sweepOrder()[sweep.k] : S.nomination[0], 1]].forEach(function (k) {
        var to = seatXY(k[1]);
        var hx = to.x - geo.cx, hy = to.y - geo.cy, dist = Math.sqrt(hx * hx + hy * hy) || 1;
        var ux = hx / dist, uy = hy / dist;
        var r0 = Math.min(bw / Math.max(Math.abs(ux), 0.001), bh / Math.max(Math.abs(uy), 0.001));
        var len = Math.max((dist - geo.d / 2 - 6 - r0) * k[2], 26);
        var deg = Math.atan2(hx, -hy) * 180 / Math.PI, was = handDeg[k[0]];
        if (was != null) deg += 360 * Math.round((was - deg) / 360);
        handDeg[k[0]] = deg;
        hands += handHTML(k[0], geo.cx + ux * r0, geo.cy + uy * r0, len, deg);
      });
    } else handDeg = {};
    return morph(layer, hands, true);
  }
  function drawEdges() {
    var t = L.teams(S.players), n = S.players.length;
    $('gm-view').innerHTML = (S.isPublic ? ICON.eye + '<span>Town Square</span>' : ICON.book + '<span>Grimoire</span>');
    $('gm-view').setAttribute('aria-label', S.isPublic ? 'Town Square. Show the Grimoire' : 'Grimoire. Show the Town Square');
    $('gm-view').title = S.isPublic ? 'Show the Grimoire' : 'Show the Town Square';
    $('gm-undo').disabled = !undos.length;
    $('gm-redo').disabled = !redos.length;
    morph($('gm-footer'), '<div class="gm-phase"><button type="button" data-act="phaseback" aria-label="Previous phase"' +
      (!S.day && !S.isNight ? ' disabled' : '') + '>' + ICON.prev + '</button><span class="gm-pname" data-key="' + esc(phaseName()) + '">' + (S.isNight ? ICON.moon : S.day ? ICON.sun : '') + phaseName() +
      '</span><button type="button" data-act="phase" aria-label="Next phase">' + ICON.next + '</button></div>' +
      (n ? '<div class="gm-alive"><b data-key="l' + t.alive + '">' + t.alive + '</b> / ' + n + ' players alive, <b data-key="v' + t.votes + '">' + t.votes + '</b>' + (t.votes === 1 ? ' vote' : ' votes') + '</div>' : ''));
    Array.prototype.forEach.call(document.querySelectorAll('.gm-tab'), function (el) {
      var on = el.dataset.act === 'sheet' ? sheet.id === el.dataset.id : tray === el.dataset.id;
      el.classList.toggle('on', on);
      el.setAttribute('aria-expanded', on ? 'true' : 'false');
      el.classList.toggle('now', el.dataset.id === (S.isNight ? (S.day <= 1 ? 'first' : 'other') : '-'));
      if (el.dataset.id === 'bluffs') el.hidden = S.isPublic;
    });
    if (S.isPublic && tray === 'bluffs') tray = '';
    drawTray();
    drawPaper();
    document.body.classList.toggle('gm-public', S.isPublic);
  }
  function drawTray() {
    var el = $('gm-tray'), html = '';
    if (tray === 'bluffs') {
      html = '<h2>Bluffs</h2>' + S.bluffs.map(function (r, i) {
        return '<button type="button" class="gm-token gm-slot' + (r ? '' : ' gm-empty') + '" data-key="b' + i + (r ? esc(r.id) : '') + '" data-act="bluff" data-i="' + i + '" aria-label="' +
          (r ? esc(r.name) + ', change bluff' : 'Choose a bluff') + '">' + (r ? tokenHTML(r) : ICON.plus) + '</button>';
      }).join('') + (H && hasRoles() && !S.bluffs.every(Boolean) ? '<button type="button" class="gm-btn gm-tshow" data-key="sug" data-act="suggestbluffs"><span>Suggest</span></button>' : '') +
        (S.bluffs.some(Boolean) ? '<button type="button" class="gm-btn gm-gold gm-tshow" data-key="show" data-act="showbluffs">' + ICON.eye + '<span>Show</span></button>' : '');
    } else if (tray === 'fabled') {
      html = '<h2>Fabled</h2>' + S.fabled.map(function (r, i) {
        return '<button type="button" class="gm-token gm-slot" data-key="f' + esc(r.id) + '" data-act="unfable" data-i="' + i + '" title="Remove" aria-label="Remove ' + esc(r.name) + '">' + tokenHTML(r) + '</button>';
      }).join('') + '<button type="button" class="gm-token gm-slot gm-empty" data-key="fadd" data-act="fable" aria-label="Add a Fabled or Loric">' + ICON.plus + '</button>';
    }
    if (html) morph(el, '<div class="gm-trayin" data-key="' + tray + '">' + html + '</div>');
    el.classList.toggle('open', !!tray);
  }
  function inPlay() {
    return S.players.map(function (p) { return p.role; }).filter(Boolean).concat(S.fabled)
      .filter(function (r, i, a) { return a.indexOf(r) === i; });
  }
  function jinxes(roles) {
    var PR = window.PageRender;
    if (!PR || !PR.scriptJinxes) return [];
    try { return PR.scriptJinxes(roles.map(function (r) { return r.src; }), script.jinxEdits || null); }
    catch (e) { return []; }
  }
  function jinxHTML(found) {
    return '<ul class="gm-jinx">' + found.map(function (j) {
      return '<li><b>' + esc(j.a.name) + '</b> and <b>' + esc(j.b.name) + '</b>: <span data-user-content>' + esc(j.text) + '</span></li>';
    }).join('') + '</ul>';
  }
  var ORN = '<img class="gm-orn" src="' + ART + 'divider-v1.webp" alt="">';
  function nightArt(n) { return '<img class="gm-sicon" src="' + ART + 'night-' + n + '-v1.webp" alt="">'; }
  function seatChips(players) {
    return (players || []).map(function (p) {
      return '<em class="' + (p.isDead ? 'gm-gone' : '') + '" data-user-content>' + esc(p.name) + '</em>';
    }).join('');
  }
  function sicon(r) { return r.icon ? iconImg(r, 'gm-sicon') : '<span class="gm-sicon"></span>'; }
  /* The paper from the right edge: the character sheet or a night sheet,
     as a short index first and in full on the second press of its tab. */
  function drawPaper() {
    var el = $('gm-paper');
    el.classList.toggle('open', !!sheet.id);
    el.classList.toggle('full', sheet.full);
    if (!sheet.id) return;
    var grim = !S.isPublic, dealt = grim && hasRoles(), nth = 0;
    var html = '<button type="button" class="gm-px" data-act="closesheet" aria-label="Close">' + ICON.close + '</button>' +
      '<button type="button" class="gm-px gm-pgrow" data-act="growsheet" aria-label="' + (sheet.full ? 'Show less' : 'Show more') + '" title="' + (sheet.full ? 'Show less' : 'Show more') + '">' +
      (sheet.full ? MI.less : MI.more) + '</button>';
    if (sheet.id === 'chars') {
      html += '<h2 data-user-content>' + esc(script.name) + '</h2>' + (script.author ? '<div class="gm-by" data-user-content>by ' + esc(script.author) + '</div>' : '');
      var live = grim ? jinxes(inPlay()) : [];
      if (live.length) html += '<h3>Jinxes in play</h3>' + jinxHTML(live);
      html += byTeam(script.roles, function (t, mine) {
        return ORN + '<h3 class="gm-t-' + t[0] + '">' + t[1] + '</h3><ul class="gm-list">' + mine.map(function (r) {
          var who = grim ? seatChips(S.players.filter(function (p) { return p.role === r; })) : '';
          return '<li class="gm-li-' + esc(r.team) + '" style="--i:' + Math.min(nth++, 24) + '" data-role="' + esc(r.id) + '">' + sicon(r) + '<div>' +
            '<button type="button" class="gm-lname" data-act="about" data-id="' + esc(r.id) + '"><b>' + esc(r.name) + '</b></button>' + who +
            (sheet.full ? '<p data-user-content>' + esc(r.ability) + '</p>' : '') + '</div></li>';
        }).join('') + '</ul>';
      }) || '<p>This script has no characters.</p>';
      if (sheet.full) {
        var all = jinxes(script.roles);
        if (all.length) html += ORN + '<h3>Jinxes</h3>' + jinxHTML(all);
      }
      html += '<img class="gm-garland" src="' + ART + 'garland-v1.webp" alt="">';
    } else {
      var first = sheet.id === 'first', key = first ? 'firstNightReminder' : 'otherNightReminder';
      var rows = nightSheets(S.players)[first ? 'first' : 'other'];
      var step = nightStep();
      function row(id, cls, icon, name, who, text) {
        return '<li class="' + cls + (ticks[sheet.id + id] ? ' done' : '') + (step && step.id === id ? ' now' : '') + '" style="--i:' + Math.min(nth++, 24) +
          '" data-role="' + esc(id) + '"><button type="button" class="gm-tick" data-act="tick" data-id="' + esc(id) +
          '" aria-label="Done: ' + esc(name) + '" aria-pressed="' + !!ticks[sheet.id + id] + '">' + ICON.check + '</button>' + icon +
          '<div><b>' + esc(name) + '</b>' + who + ((sheet.full || (step && step.id === id)) && text ? '<p data-user-content>' + marks(text) + '</p>' : '') + '</div></li>';
      }
      html += '<h2>' + (first ? 'First Night' : 'Other Nights') + '</h2>' + ORN + '<ul class="gm-list">' +
        row('@dusk', '', nightArt('dusk'), 'Dusk', '', 'Check that every player has their eyes closed.') +
        rows.map(function (r) {
          var held = (r.players || []).length || r.id.charAt(0) === '@' || S.fabled.some(function (f) { return f.id === (r.of || r.id); });
          return row(r.id, 'gm-li-' + esc(r.team) + (dealt && !held ? ' out' : ''), r.id === '@minioninfo' ? nightArt('minion') : r.id === '@demoninfo' ? nightArt('demon') : sicon(r), r.name, grim ? seatChips(r.players) : '', r[key]);
        }).join('') +
        row('@dawn', '', nightArt('dawn'), 'Dawn', '', 'Wait a moment, then call for eyes open and say who died.') + '</ul>';
    }
    var top = el.dataset.id === sheet.id ? el.scrollTop : 0;
    morph(el, '<div class="gm-sheet" data-key="' + sheet.id + (sheet.full ? '-full' : '') + '">' + html + '</div>');
    el.dataset.id = sheet.id;
    el.scrollTop = top;
  }
  /* The step of the night the Storyteller is on: on the open night sheet,
     the first row not yet ticked off that a character in play wakes for.
     Its row is marked and its seats glow on the table. */
  function nightRows() {
    if (sheet.id !== 'first' && sheet.id !== 'other') return [];
    var rows = nightSheets(S.players)[sheet.id];
    var dealt = !S.isPublic && hasRoles();
    return [{ id: '@dusk', players: [] }].concat(rows.filter(function (r) {
      return !dealt || (r.players || []).length || r.id.charAt(0) === '@' || S.fabled.some(function (f) { return f.id === (r.of || r.id); });
    }), [{ id: '@dawn', players: [] }]);
  }
  // Pointing at a row of a sheet lights the seats holding that character.
  var hoverRole = '';
  function litSeats(id) {
    var row = nightRows().filter(function (r) { return r.id === id; })[0];
    if (row && row.players) return row.players;
    return S.players.filter(function (p) { return p.role && p.role.id === id; });
  }
  function nightStep() {
    if (S.isPublic) return null;
    return nightRows().filter(function (r) { return !ticks[sheet.id + r.id]; })[0] || null;
  }
  function draw() { paintField(); drawBoard(); drawEdges(); }

  /* ── windows ── */
  var lastFocus = null;
  /* A window opens by rising into place over a veil that fades in. One
     already open is reused: the same window drawn again (the character
     picker after a tap) is changed in place, so nothing jumps; a different
     one slides its new contents in. Closing plays it all backwards. */
  function openModal(title, body, cls) {
    var m = $('gm-modal'), win, same = false;
    if (!m) {
      lastFocus = document.activeElement;
      m = document.createElement('div');
      m.className = 'gm-modal';
      m.id = 'gm-modal';
      m.innerHTML = '<div class="gm-win" role="dialog" aria-modal="true"><div class="gm-head"><h2 data-user-content></h2>' +
        '<button type="button" class="gm-x" data-act="close" aria-label="Close">' + ICON.close + '</button></div><div class="gm-body"></div></div>';
      document.body.appendChild(m);
      fx(m, [{ opacity: 0 }, { opacity: 1 }], { duration: 220, easing: 'ease-out' });
      fx(m.firstChild, [{ opacity: 0, translate: '0 28px', scale: '0.96' }, { opacity: 1, translate: '0 0', scale: '1' }], { duration: 340 });
    } else {
      same = m.firstChild.getAttribute('aria-label') === title;
      var was = modalDone; modalDone = null;
      if (was) was(null);
    }
    win = m.firstChild;
    win.className = 'gm-win ' + (cls || '');
    win.style.cssText = ''; m.classList.remove('gm-at');
    win.setAttribute('aria-label', title);
    win.querySelector('.gm-head h2').textContent = title;
    var bodyEl = win.querySelector('.gm-body');
    if (same) morph(bodyEl, body);
    else {
      bodyEl.innerHTML = body;
      if (m.dataset.shown) fx(bodyEl, [{ opacity: 0, translate: '18px 0' }, { opacity: 1, translate: '0 0' }], { duration: 260 });
    }
    m.dataset.shown = '1';
    if (!same) {
      var first = m.querySelector('input[type="text"],textarea') || m.querySelector('.gm-x');
      if (first) { first.focus({ preventScroll: true }); if (first.select && first.type === 'text') first.select(); }
    }
    return m;
  }
  function closeModal(keep) {
    var m = $('gm-modal'); modalDone = null;
    if (m) {
      m.removeAttribute('id');
      m.inert = true;
      m.style.pointerEvents = 'none';
      var a = fx(m, [{ opacity: 1 }, { opacity: 0 }], { duration: 180, easing: 'ease-in', fill: 'forwards' });
      fx(m.firstChild, [{ translate: '0 0', scale: '1' }, { translate: '0 16px', scale: '0.97' }], { duration: 180, easing: 'ease-in', fill: 'forwards' });
      if (a) a.onfinish = a.oncancel = function () { m.remove(); }; else m.remove();
    }
    if (!keep && lastFocus && lastFocus.isConnected) { try { lastFocus.focus({ preventScroll: true }); } catch (e) {} }
  }
  var modalDone = null;
  // A question with a text box. Resolves with the text, or null if closed.
  function ask(title, value, placeholder) {
    return new Promise(function (resolve) {
      openModal(title, '<form class="gm-ask" data-form="ask"><input type="text" maxlength="60" value="' + esc(value || '') +
        '" placeholder="' + esc(placeholder || '') + '" autocomplete="off" aria-label="' + esc(title) + '"><button type="submit" class="gm-btn gm-gold">OK</button></form>', 'gm-narrow');
      modalDone = resolve;
    });
  }
  // The same with room to write: a note about a player.
  function askLong(title, value) {
    return new Promise(function (resolve) {
      openModal(title, '<form class="gm-ask gm-askl" data-form="ask"><textarea rows="5" maxlength="' + NOTE_MAX + '" aria-label="' + esc(title) + '">' +
        esc(value || '') + '</textarea><button type="submit" class="gm-btn gm-gold">Save</button></form>', 'gm-narrow');
      modalDone = resolve;
    });
  }
  /* A message to show one player: words, and up to three characters. It
     is written in a window only the Storyteller sees, then shown large on a
     dark card to hold up or hand over. Nothing of it is kept. */
  var PHRASES = ['You are', 'You are now', 'You learn', 'This is the Demon', 'These are your Minions', 'These characters are not in play',
    'This player is', 'You are good', 'You are evil', 'Yes', 'No', 'Did you nominate today?', 'Did you vote today?', 'Choose a player', 'Choose a character'];
  var card = null;
  function openCard() {
    if (!card) card = { text: '', roles: [] };
    openModal('Show a message', '<div class="gm-cardmk"><input type="text" class="gm-input" id="gm-cardtext" maxlength="120" placeholder="Message" aria-label="Message" autocomplete="off" value="' + esc(card.text) + '">' +
      '<div class="gm-chips">' + PHRASES.map(function (t, k) { return '<button type="button" class="gm-chip" data-act="c-say" data-k="' + k + '">' + t + '</button>'; }).join('') +
      [0, 1, 2, 3, 4, 5, 6].map(function (n) { return '<button type="button" class="gm-chip gm-num" data-act="c-num" data-k="' + n + '">' + n + '</button>'; }).join('') + '</div>' +
      '<div class="gm-cardroles">' + card.roles.map(function (r, k) {
        return '<button type="button" class="gm-pick ' + teamClass(r) + '" data-act="c-unrole" data-k="' + k + '" title="Take off"><span class="gm-token gm-small">' + tokenHTML(r) + '</span><span>' + esc(r.name) + '</span></button>';
      }).join('') + (card.roles.length < 3 ? btn('c-role', 'Add a character', 'gm-purple') : '') + '</div>' +
      '<p class="gm-foot">' + btn('c-show', 'Show', 'gm-gold') + btn('c-clear', 'Clear') + '</p></div>');
    $('gm-cardtext').addEventListener('input', function () { card.text = this.value; });
    // On a phone the keyboard would cover the phrases: the box takes focus only when tapped.
    if (!fine.matches) $('gm-cardtext').blur();
  }
  function showCard() {
    var many = card.roles.length;
    openModal('Message', '<button type="button" class="gm-card" data-act="c-back" aria-label="Back to the message">' +
      (card.text ? '<span class="gm-cardsay' + (card.text.length < 5 ? ' gm-big' : '') + '" data-user-content>' + esc(card.text) + '</span>' : '') +
      (many ? '<span class="gm-bluffshow">' + card.roles.map(function (r, i) {
        return '<span style="--i:' + i + '"><span class="gm-token gm-show">' + tokenHTML(r) + '</span><b>' + esc(r.name) + '</b></span>';
      }).join('') + '</span>' : '') + '</button>', 'gm-cardwin');
  }
  var KEYS = [['C', 'Characters'], ['F', 'First night'], ['O', 'Other nights'], ['B', 'Bluffs'], ['V', 'Grimoire or Town Square'], ['M', 'Show a message'],
    ['T', 'Timer'], ['A', 'Add seat'], ['N', 'Night step done'], ['Ctrl Z', 'Undo'], ['Ctrl Y', 'Redo'], ['Esc', 'Close'], ['?', 'This list']];
  function openKeys() {
    openModal('Keyboard shortcuts', '<dl class="gm-keys">' + KEYS.map(function (k) { return '<dt><kbd>' + k[0] + '</kbd></dt><dd>' + k[1] + '</dd>'; }).join('') + '</dl>', 'gm-narrow');
  }
  var fine = matchMedia('(pointer: fine)');
  /* The table alone: the wiki's bar put away, to give the seats its room.
     Kept per browser (localStorage botc_grimoire_focus); the menu brings
     the bar back. */
  var focus = false;
  try { focus = localStorage.getItem('botc_grimoire_focus') === '1'; } catch (e) {}
  function setFocus(on) {
    focus = !!on;
    document.body.classList.toggle('gm-focus', focus);
    try { if (focus) localStorage.setItem('botc_grimoire_focus', '1'); else localStorage.removeItem('botc_grimoire_focus'); } catch (e) {}
    if (!$('gm-app').hidden) { $('gm-app').classList.add('gm-still'); drawBoard(); requestAnimationFrame(function () { requestAnimationFrame(function () { $('gm-app').classList.remove('gm-still'); }); }); }
  }
  document.body.classList.toggle('gm-focus', focus);
  function sure(title, yes) {
    return new Promise(function (resolve) {
      openModal(title, '<div class="gm-ask">' + btn('yes', esc(yes), 'gm-gold') + btn('close', 'Cancel') + '</div>', 'gm-narrow');
      modalDone = resolve;
    });
  }
  function byTeam(roles, each) {
    return TEAMS.map(function (t) {
      var mine = roles.filter(function (r) { return r.team === t[0]; });
      return mine.length ? each(t, mine) : '';
    }).join('') + (function () {
      var known = TEAMS.map(function (t) { return t[0]; });
      var rest = roles.filter(function (r) { return known.indexOf(r.team) < 0; });
      return rest.length ? each(['other', 'Other'], rest) : '';
    })();
  }
  function teamClass(role) { return 'gm-team-' + (TEAMS.some(function (t) { return t[0] === role.team; }) ? role.team : 'other'); }
  function pickHTML(r, act, on, extra) {
    return '<button type="button" class="gm-pick ' + teamClass(r) + (on ? ' on' : '') + '" data-key="' + act + esc(r.id) + '" data-act="' + act + '" data-id="' + esc(r.id) +
      '" title="' + esc(r.ability) + '"' + (act === 'sel' ? ' aria-pressed="' + !!on + '"' : '') + '><span class="gm-token gm-small">' + tokenHTML(r) + '</span>' +
      (r.setup ? '<span class="gm-flag" title="Changes the setup">' + ICON.warn + '</span>' : '') + (extra || '') + '<span>' + esc(r.name) + '</span></button>';
  }

  /* A window to choose from: tabs across the top, a search box, and the
     things themselves. `tabs` is [{label, items}], `cell(item, k)` draws one
     and `text(item)` is what the search reads. */
  var pk = null;
  function openPicker(title, tabs, cell, text, foot) {
    pk = { tabs: tabs.filter(function (t) { return t.items.length; }), tab: 0, cell: cell, text: text };
    if (!pk.tabs.length) pk.tabs = [tabs[0]];
    openModal(title, '<div class="gm-bar">' + (pk.tabs.length > 1 ? pk.tabs.map(function (t, i) {
      return '<button type="button" class="gm-ptab" data-act="ptab" data-i="' + i + '">' + t.label + '</button>';
    }).join('') : '') + '<input type="search" class="gm-input" id="gm-pq" placeholder="Search" aria-label="Search" autocomplete="off"></div>' +
      '<div class="gm-grid" id="gm-pgrid"></div>' + (foot || ''));
    $('gm-pq').addEventListener('input', drawPicker);
    drawPicker();
  }
  function drawPicker() {
    if (!pk || !$('gm-pgrid')) return;
    var q = ($('gm-pq').value || '').toLowerCase().trim();
    var items = pk.tabs[pk.tab].items.filter(function (it) { return !q || pk.text(it).toLowerCase().indexOf(q) >= 0; });
    morph($('gm-pgrid'), items.map(function (it, k) {
      return pk.cell(it).replace('<button ', '<button style="--i:' + Math.min(k, 30) + '" ');
    }).join('') || '<p class="gm-none">' + (q ? 'Nothing by that name.' : 'Nothing here.') + '</p>');
    Array.prototype.forEach.call(document.querySelectorAll('.gm-ptab'), function (el) {
      var on = +el.dataset.i === pk.tab;
      el.classList.toggle('on', on); el.setAttribute('aria-pressed', on);
    });
  }
  function roleText(r) { return r.name; }

  var target = -1;               // the seat (or -1 - bluff slot) a window is about
  // What a player says they are: the Storyteller's own record, never shown
  // in the Town Square.
  var claiming = false;
  // One of a character's steps: the next taps on seats place its reminder.
  function giveStep(k) {
    var p = S.players[target], g = H && p && p.role ? H.picks(p.role)[k] : null;
    closeModal();
    if (g) { pending = { kind: 'give', from: target, role: p.role.id, name: g.reminder, left: g.n, until: g.until, say: g.prompt }; changed(); }
  }
  function openClaim(index) {
    target = index; claiming = true; causing = false;
    var now = S.players[index].claim || null;
    openPicker(S.players[index].name + ' claims to be', [{ label: 'Characters', items: script.roles }, { label: 'Other Travellers', items: otherTravellers }],
      function (r) { return pickHTML(r, 'setrole', r === now); }, roleText,
      now ? '<p class="gm-foot">' + btn('setrole', 'No claim', '', ' data-id=""') + '</p>' : '');
  }
  /* What killed a player, when an ability did: the Storyteller's own mark,
     drawn as that character's icon on top of the shroud (Grimoire view only).
     Help only: nothing sets it but the Storyteller, and the menu can hide it. */
  var causing = false, causes = true;
  try { causes = localStorage.getItem('botc_grimoire_causes') !== '0'; } catch (e) {}
  function openCause(index) {
    target = index; claiming = false; causing = true;
    var now = S.players[index].cause || null, play = inPlay();
    openPicker(S.players[index].name + ' died to', [{ label: 'In play', items: play }, { label: 'All characters', items: script.roles.concat(script.fabled) }],
      function (r) { return pickHTML(r, 'setrole', r === now); }, roleText,
      now ? '<p class="gm-foot">' + btn('setrole', 'No cause', '', ' data-id=""') + '</p>' : '');
  }
  function openRolePicker(index) {
    target = index; claiming = false; causing = false;
    if (pass) pass.pick = -1;
    var roles = script.roles;
    // RoleModal.vue: a bluff is never a character a player already holds.
    if (index < 0) roles = roles.filter(function (r) { return !S.players.some(function (p) { return p.role === r; }); });
    var now = index < 0 ? S.bluffs[-index - 1] : S.players[index].role;
    openPicker(index < 0 ? 'Bluff' : 'Character for ' + S.players[index].name,
      [{ label: 'Available', items: roles }, { label: 'Other Travellers', items: index >= 0 ? otherTravellers : [] }],
      function (r) { return pickHTML(r, 'setrole', r === now); }, roleText,
      now ? '<p class="gm-foot">' + btn('setrole', 'Remove character', '', ' data-id=""') + '</p>' : '');
  }
  function openReminders(index) {
    target = index;
    var found = L.availableReminders(script.roles, S.players, S.bluffs, S.fabled, otherTravellers);
    var live = {};
    inPlay().concat(S.bluffs.filter(Boolean)).forEach(function (r) { live[r.id] = true; });
    found.forEach(function (rem, k) { rem.k = k; });
    openReminders.found = found;
    openPicker('Reminder for ' + S.players[index].name, [
      { label: 'Relevant', items: found.filter(function (rem) { return live[rem.role] || !byId[rem.role]; }) },
      { label: 'Other', items: found.filter(function (rem) { return !live[rem.role] && byId[rem.role]; }) }
    ], function (rem) {
      return '<button type="button" class="gm-pick" data-key="r' + rem.k + '" data-act="pickrem" data-k="' + rem.k + '"><span class="gm-rem">' + reminderFace(rem) + '</span><span>' + esc(byId[rem.role] ? byId[rem.role].name : rem.name) + '</span></button>';
    }, function (rem) { return rem.name + ' ' + (byId[rem.role] ? byId[rem.role].name : ''); });
  }
  /* The menu for a seat says what can be done to it right now, and leaves
     out what cannot. */
  function openSeat(index) {
    target = index;
    var p = S.players[index], grim = !S.isPublic, it = menuItem, many = S.players.length > 1;
    var give = grim && H && p.role ? H.picks(p.role) : [];
    // Who this is: the character's token and name, over what can be done.
    var who = grim && p.role ? '<div class="gm-who ' + teamClass(p.role) + '"><span class="gm-token gm-small">' + tokenHTML(p.role) + '</span><div><b>' + esc(p.role.name) + '</b>' +
      '<small>' + (p.isDead ? (p.isVoteless ? 'Dead, vote used' : 'Dead, vote unused') : 'Alive') + '</small></div></div>' : '';
    if (grim && p.cause) who += '<p class="gm-claim">Died to the <b data-user-content>' + esc(p.cause.name) + '</b>.</p>';
    if (grim && p.claim) who += '<p class="gm-claim">Claims to be the <b data-user-content>' + esc(p.claim.name) + '</b>' + (p.role && p.claim !== p.role ? '' : p.role ? ' (true)' : '') + '.</p>';
    if (grim && p.note) who += '<p class="gm-note" data-user-content>' + esc(p.note) + '</p>';
    if (grim) who += hintHTML(index);
    openModal(p.name, who + menuGroups([
      [grim ? it('m-role', 'role', p.role ? 'Change character' : 'Choose a character') : '', grim && p.role ? it('m-show', 'show', 'Show ' + esc(p.role.name)) : '',
        grim && p.role ? it('m-about', 'script', 'About ' + esc(p.role.name)) : '',
        give.map(function (g, k) { return it('m-give' + k, 'rem', 'Pick ' + g.n + (g.n === 1 ? ' player: ' : ' players: ') + '<span data-user-content>' + esc(g.reminder) + '</span>' +
          (g.until ? '<small> until ' + g.until + '</small>' : '')); }).join(''),
        grim ? it('m-rem', 'rem', 'Add a reminder') : '', grim ? it('m-claim', 'pronouns', p.claim ? 'Change the claim' : 'Record a claim') : '', grim ? it('m-note', 'rename', p.note ? 'Edit the note' : 'Write a note') : '',
        grim ? it('m-card', 'card', 'Show a message') : ''],
      [it('m-dead', p.isDead ? 'alive' : 'dead', p.isDead ? 'Bring back to life' : 'Mark as dead'),
        grim && p.isDead ? it('m-cause', 'dead', p.cause ? 'Change the cause of death' : 'Cause of death') : '',
        p.isDead ? it('m-ghost', 'vote', p.isVoteless ? 'Give back the vote token' : 'Vote token used') : '',
        !S.nomination && many ? it('m-nominate', 'nominate', 'Nominate') : ''],
      [it('m-rename', 'name', 'Rename'), it('m-pronouns', 'pronouns', 'Pronouns'), many ? it('m-move', 'move', 'Move to a seat') + it('m-swap', 'swap', 'Swap seats') : ''],
      [it('m-remove', 'remove', 'Remove seat', 'gm-danger')]
    ]), 'gm-narrow');
    beside(index);
  }
  // On a wide screen with a mouse the seat's menu opens beside its seat,
  // on the side with more room, and the table stays in view behind it.
  var roomy = window.matchMedia ? window.matchMedia('(min-width: 901px) and (pointer: fine)') : { matches: false };
  function beside(index) {
    var m = $('gm-modal'), tok = document.querySelector('#gm-board [data-act="token"][data-i="' + index + '"]');
    if (!m || !tok || !roomy.matches) return;
    var win = m.firstChild, r = tok.getBoundingClientRect(), vw = window.innerWidth, vh = window.innerHeight;
    var w = Math.min(340, vw - 16), gap = 14;
    win.style.cssText = 'position:fixed;margin:0;width:' + w + 'px;max-height:' + (vh - 16) + 'px;';
    var h = win.offsetHeight;
    var left = r.right + gap + w <= vw - 8 ? r.right + gap : r.left - gap - w;
    if (left < 8) left = Math.max(8, Math.min(vw - w - 8, r.left + r.width / 2 - w / 2));
    var top = Math.max(8, Math.min(vh - h - 8, r.top + r.height / 2 - h / 2));
    win.style.left = Math.round(left) + 'px'; win.style.top = Math.round(top) + 'px';
    m.classList.add('gm-at');
  }
  /* What this seat's character would learn if it is working (Empath, Chef):
     the true answer, who may register otherwise, and a reason it may be
     false. Help only; shown in the seat's menu, never in the Town Square. */
  function hintHTML(index) {
    var due = S.isNight ? S.day - 1 : S.day, x = S.exec && S.exec.day === due ? S.exec : null;
    var h = H && hasRoles() ? H.hint(S.players, index, { asked: S.isNight ? S.day > 1 : !!x,
      executed: x ? { name: x.name, role: byId[x.role] ? byId[x.role].name : '' } : null }) : null;
    if (!h) return '';
    function names(list) { return list.map(function (j) { return '<b data-user-content>' + esc(S.players[j].name) + '</b>'; }).join(' and '); }
    var line = h.kind === 'fortuneteller'
      ? (h.seats.length ? 'Yes if they choose ' + h.seats.map(function (j) {
          return '<b data-user-content>' + esc(S.players[j].name) + '</b>' + (h.herring.indexOf(j) >= 0 ? ' (red herring)' : ''); }).join(' or ') + '.' : 'No Demon and no red herring yet.')
      : h.kind === 'undertaker'
      ? (h.executed ? 'Executed ' + (S.isNight ? 'yesterday' : 'today') + ': <b data-user-content>' + esc(h.executed.name) + '</b>' +
          (h.executed.role ? ', the <b data-user-content>' + esc(h.executed.role) + '</b>.' : '.') : 'Nobody was executed yesterday.')
      : h.kind === 'empath'
      ? (h.seats.length ? 'Living neighbours: ' + names(h.seats) + '. ' : '') + h.value + ' evil.'
      : h.value + (h.value === 1 ? ' pair' : ' pairs') + ' of evil neighbours.';
    var extra = h.differs.map(function (d) {
      return '<b data-user-content>' + esc(S.players[d.seat].name) + '</b> (' + esc(S.players[d.seat].role.name) + ') may register as ' + d.as + '.';
    });
    if (h.impaired) extra.push(esc(h.impaired) + ': the answer may be false.');
    return '<p class="gm-hint">' + line + (extra.length ? '<small>' + extra.join(' ') + '</small>' : '') + '</p>';
  }
  // The three bluffs, large, to show the Demon.
  function showBluffs() {
    var got = S.bluffs.filter(Boolean);
    openModal('These characters are not in play', '<div class="gm-bluffshow">' + got.map(function (r, i) {
      return '<div style="--i:' + i + '"><span class="gm-token gm-show">' + tokenHTML(r) + '</span><b>' + esc(r.name) + '</b></div>';
    }).join('') + '</div>');
  }
  function showCharacter(role) {
    openModal(role.name, '<div class="gm-showbox"><span class="gm-token gm-show">' + tokenHTML(role) + '</span>' +
      '<p class="gm-ability" data-user-content>' + esc(role.ability) + '</p>' +
      (role.href ? '<p><a href="' + esc(role.href) + '" target="_blank" rel="noopener">Open its page</a></p>' : '') + '</div>', 'gm-narrow');
  }

  var selection = null, multiple = false, locking = false;
  function locked() {
    return !!selection && Object.keys(selection).some(function (t) { return selection[t].some(function (e) { return e.locked && e.selected; }); });
  }
  /* Shuffle with locks: the locked characters stay, the rest are drawn
     again. The counts are the ones for this many players; a team with more
     locked than its count keeps them all and Townsfolk give up the room
     (then Outsiders, Minions, the Demon). */
  function reroll() {
    var count = L.nonTravellers(S.players), row = L.composition(count) || {};
    var order = ['townsfolk', 'outsider', 'minion', 'demon'], need = {}, held = {}, over = -count;
    order.forEach(function (t) {
      held[t] = (selection[t] || []).reduce(function (a, e) { return a + (e.locked ? e.selected : 0); }, 0);
      need[t] = Math.max(selection[t] ? row[t] || 0 : 0, held[t]); over += need[t];
    });
    order.forEach(function (t) { while (over > 0 && need[t] > held[t]) { need[t]--; over--; } });
    Object.keys(selection).forEach(function (t) {
      var free = selection[t].filter(function (e) { if (!e.locked) e.selected = 0; return !e.locked; });
      for (var x = (need[t] || 0) - (held[t] || 0); x > 0 && free.length; x--) free.splice(Math.floor(Math.random() * free.length), 1)[0].selected = 1;
    });
  }
  var LOCK = '<span class="gm-lock" title="Locked"><svg viewBox="0 0 20 20" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4.5" y="9" width="11" height="8"/><path d="M7 9V6.5a3 3 0 016 0V9"/></svg></span>';
  function openAssign() {
    var count = L.nonTravellers(S.players);
    if (count < 5) { openModal('Characters', '<p>A game needs at least 5 players. Add more seats first.</p><p class="gm-foot">' + btn('add', 'Add seat', 'gm-gold') + '</p>', 'gm-narrow'); return; }
    if (!selection) selection = L.selectRandomRoles(script.roles, count);
    var row = L.composition(count);
    var total = L.selectedCount(selection);
    // Help only: what the picked setup characters do to the counts.
    var chosen = [], got = {};
    TEAMS.forEach(function (t) {
      (selection[t[0]] || []).forEach(function (e) { if (e.selected) { chosen.push(e.role); got[t[0]] = (got[t[0]] || 0) + e.selected; } });
    });
    var ws = H && row ? H.setup(row, chosen) : null;
    var want = ws && ws.expected.length === 1 ? ws.expected[0] : row;
    var body = TEAMS.map(function (t) {
      var mine = selection[t[0]];
      if (!mine) return '';
      var picked = mine.reduce(function (a, e) { return a + e.selected; }, 0);
      return '<div class="gm-teamrow gm-team-' + t[0] + '"><div class="gm-count">' + picked + (want[t[0]] != null ? '/' + want[t[0]] : '') +
        '<small>' + t[1] + '</small></div><div class="gm-grid">' + mine.map(function (e) {
          return pickHTML(e.role, 'sel', e.selected, (e.selected > 1 ? '<span class="gm-times">' + e.selected + '</span>' : '') + (e.locked && e.selected ? LOCK : ''));
        }).join('') + '</div></div>';
    }).join('');
    body += (ws && ws.mods.length ? worksheetHTML(row, ws, got)
      : '<p class="gm-warn"' + (L.hasSetupRoles(selection) ? '' : ' hidden') + '>' + ICON.warn + '<span>A selected character changes the setup. The counts do not allow for it.</span></p>') +
      '<p class="gm-warn"' + (total > count ? '' : ' hidden') + '>' + ICON.warn + '<span>' + total + ' characters for ' + count + ' players. Take some out.</span></p>' +
      '<div class="gm-foot">' + btn('deal', 'Assign ' + total + ' characters', 'gm-gold', !total || total > count ? ' disabled' : '') +
      btn('reshuffle', locked() ? 'Shuffle the rest' : 'Shuffle', 'gm-purple') +
      btn('locking', 'Lock', locking ? 'gm-gold on' : '', ' aria-pressed="' + locking + '"') +
      '<label class="gm-check"><input type="checkbox" data-act="multi"' + (multiple ? ' checked' : '') + '> Allow duplicates</label></div>' +
      (locking ? '<p class="gm-aside">Tap a character to lock it. Shuffle changes the rest.</p>' : '');
    var m = $('gm-modal'), top = m ? m.querySelector('.gm-win').scrollTop : 0;
    openModal('Characters for ' + count + ' players', body);
    $('gm-modal').querySelector('.gm-win').scrollTop = top;
  }

  // The counts as a row of four numbers in the teams' colours.
  function countsHTML(c) {
    return '<span class="gm-ws-n">' + ['townsfolk', 'outsider', 'minion', 'demon'].map(function (t) {
      return '<b class="gm-c-' + t + '">' + c[t] + '</b>';
    }).join('<i>/</i>') + '</span>';
  }
  /* The setup worksheet under the character picker: the counts for this
     many players, each picked character that changes the setup with what
     it says, and the counts to aim for. It advises; Assign stays the
     Storyteller's. */
  function worksheetHTML(base, ws, got) {
    var fits = H.fits(got, ws.expected);
    var rows = '<li><span>' + L.nonTravellers(S.players) + ' players</span>' + countsHTML(base) + '</li>' + ws.mods.map(function (m) {
      return '<li><span><b>' + esc(m.role.name) + '</b>' + (m.text ? ' <em data-user-content>[' + esc(m.text) + ']</em>' : '') + '</span>' +
        (m.choices ? '' : '<small>Your call</small>') + '</li>';
    }).join('');
    if (ws.changed) rows += ws.expected.map(function (e, k) {
      return '<li class="gm-ws-aim"><span>' + (k ? 'or' : 'Aim for') + '</span>' + countsHTML(e) + '</li>';
    }).join('');
    return '<ul class="gm-ws' + (ws.changed && !fits ? ' off' : '') + '">' + rows + '</ul>' +
      (ws.changed && !ws.expected.length ? '<p class="gm-warn">' + ICON.warn + '<span>These characters cannot all be in one game of this size.</span></p>' : '');
  }

  /* The almanac in the book: one character's ability, what to do with it at
     night, its reminders and its jinxes on this script, with the way to its
     wiki page. From a seat (back goes to that seat's menu) or the sheet. */
  function openAbout(role, index) {
    var team = (TEAMS.filter(function (t) { return t[0] === role.team; })[0] || [])[1] || 'Other';
    var mine = function (e) { return e && (e === role.src || (e.slug || e.id) === role.id); };
    var live = {};
    // Who is in play is the Storyteller's to know.
    if (!S.isPublic) inPlay().forEach(function (r) { live[r.id] = true; });
    var jx = jinxes(script.roles).filter(function (j) { return mine(j.a) || mine(j.b); });
    function part(h, text) { return text ? '<h3 class="gm-ab-h">' + h + '</h3><p class="gm-ab-p" data-user-content>' + marks(text) + '</p>' : ''; }
    var rems = role.reminders.concat(role.remindersGlobal);
    var body = '<div class="gm-who ' + teamClass(role) + '"><span class="gm-token gm-small">' + tokenHTML(role) + '</span><div><b data-user-content>' + esc(role.name) + '</b>' +
      '<small>' + team.replace(/s$/, '') + (role.creator ? ' <span data-user-content>by ' + esc(role.creator) + '</span>' : '') + '</small></div></div>' +
      '<p class="gm-ab-p gm-ab-a" data-user-content>' + esc(role.ability) + '</p>' +
      part('First night', role.firstNightReminder) + part('Other nights', role.otherNightReminder) +
      (rems.length ? '<h3 class="gm-ab-h">Reminders</h3><p class="gm-ab-r" data-user-content>' + rems.map(function (n) { return '<span>' + esc(n) + '</span>'; }).join('') + '</p>' : '') +
      (jx.length ? '<h3 class="gm-ab-h">Jinxes</h3><ul class="gm-jinx gm-ab-j">' + jx.map(function (j) {
        var other = mine(j.a) ? j.b : j.a, on = live[other.slug || other.id];
        return '<li><b data-user-content>' + esc(other.name) + '</b>' + (on ? ' <em>In play</em>' : '') + ': <span data-user-content>' + esc(j.text) + '</span></li>';
      }).join('') + '</ul>' : '') +
      '<p class="gm-foot">' + (index >= 0 ? btn('m-back', 'Back') : '') +
      (role.href ? '<a class="gm-btn gm-purple" href="' + esc(role.href) + '" target="_blank" rel="noopener">' + (role.official ? 'Official wiki' : 'Wiki page') + '</a>' : '') + '</p>';
    openModal('About', body, 'gm-narrow');
  }

  /* Pass the phone round: each player in turn sees their own character and
     nobody else's. For a table with one phone and no tokens. The table goes
     to the Town Square first and stays there, so the Grimoire is never
     behind the window. A character that does not know what it is (Drunk,
     Lunatic, Marionette) is shown as what the Storyteller picks. Nothing of
     it is saved. */
  var pass = null;                // { i, as: {seat key: role}, pick }
  var UNAWARE = /do(?:es)? not know (?:you are|that you are)|you think you are/i;
  function unaware(p) { return !!(p.role && UNAWARE.test(p.role.ability)); }
  function startPass() {
    pass = { i: -1, as: {}, pick: -1 };
    if (S.players.some(unaware)) openPassPrep(); else passGo();
  }
  function openPassPrep() {
    var rows = '', ready = true;
    S.players.forEach(function (p, i) {
      if (!unaware(p)) return;
      var as = pass.as[p.k];
      if (!as) ready = false;
      rows += '<li><span><b data-user-content>' + esc(p.name) + '</b> is the ' + esc(p.role.name) + '</span>' +
        '<button type="button" class="gm-btn gm-tshow" data-act="p-as" data-i="' + i + '">' + (as ? 'Sees ' + esc(as.name) : 'Choose what they see') + '</button></li>';
    });
    openModal('Pass the phone round', '<ul class="gm-ws gm-passprep">' + rows + '</ul><p class="gm-foot">' +
      btn('p-go', 'Start', 'gm-gold', ready ? '' : ' disabled') + '</p>', 'gm-narrow');
  }
  function passGo() {
    if (!S.isPublic) { S.isPublic = true; changed(); }
    passNext();
  }
  function passNext() {
    do { pass.i++; } while (pass.i < S.players.length && !S.players[pass.i].role);
    var p = S.players[pass.i];
    if (!p) {
      pass = null;
      return openModal('Pass the phone round', '<div class="gm-card gm-pass"><span class="gm-cardsay">Hand the phone back to the Storyteller</span>' +
        btn('x-close', 'Done', 'gm-gold') + '</div>', 'gm-cardwin');
    }
    openModal('Pass the phone round', '<div class="gm-card gm-pass"><span class="gm-passto">Pass the phone to</span><span class="gm-cardsay" data-user-content>' + esc(p.name) + '</span>' +
      '<button type="button" class="gm-btn gm-gold" data-act="p-show">I am <span data-user-content>' + esc(p.name) + '</span></button></div>', 'gm-cardwin');
  }
  function passShow() {
    var p = S.players[pass.i], role = pass.as[p.k] || p.role;
    openModal('Pass the phone round', '<div class="gm-card gm-pass"><span class="gm-token gm-show">' + tokenHTML(role) + '</span>' +
      '<span class="gm-passname ' + teamClass(role) + '" data-user-content>' + esc(role.name) + '</span>' +
      '<p class="gm-ability" data-user-content>' + esc(role.ability) + '</p>' + btn('p-next', 'Hide and pass on', 'gm-gold') + '</div>', 'gm-cardwin');
  }

  /* The end of the game: who won, and every seat with its character, to
     show the table. The Grimoire is the Storyteller's until this is opened
     on purpose. */
  function openReveal(side) {
    var body = '<p class="gm-foot gm-revside">' + ['Good', 'Evil'].map(function (w) {
      return btn('x-reveal', w + ' wins', side === w ? (w === 'Good' ? 'gm-purple on' : 'gm-gold on') : '', ' data-id="' + w + '" aria-pressed="' + (side === w) + '"');
    }).join('') + '</p>';
    if (side) body += '<h3 class="gm-revwin gm-rev-' + side.toLowerCase() + '">' + side + ' wins</h3>';
    body += '<ul class="gm-reveal">' + S.players.map(function (p) {
      var r = p.role;
      return '<li class="' + (p.isDead ? 'dead ' : '') + (r ? teamClass(r) : '') + '"><span class="gm-token gm-small">' + (r ? tokenHTML(r) : '') + '</span><div><b data-user-content>' + esc(p.name) + '</b>' +
        '<small data-user-content>' + (r ? esc(r.name) : 'No character') + (p.isDead ? ' (dead)' : '') + '</small></div></li>';
    }).join('') + '</ul>' + (S.bluffs.some(Boolean) ? '<p class="gm-revbluffs" data-user-content>Bluffs: ' + esc(S.bluffs.filter(Boolean).map(function (r) { return r.name; }).join(', ')) + '</p>' : '') +
      '<p class="gm-foot">' + btn('x-copyreveal', 'Copy as text', '', side ? ' data-id="' + side + '"' : '') + '</p>' +
      '<h3 class="gm-ab-h">Reveal one by one</h3><p class="gm-foot gm-revside">' + CER_ORDERS.map(function (o, k) {
        return btn('x-ceremony', o, k ? '' : 'gm-gold', ' data-id="' + k + '"');
      }).join('') + '</p>';
    revSide = side || '';
    openModal('The game is over', body);
  }
  /* The reveal, one seat at a time, for the table to watch: every seat face
     down, Next turns the next one over (or tap any seat). The order is the
     Storyteller's pick. Nothing of it is saved. */
  var CER_ORDERS = ['Round the table', 'Evil last', 'Demon last'], revSide = '', cer = null;
  function startCeremony(kind) {
    var idx = S.players.map(function (_, i) { return i; });
    var rank = function (i) {
      var t = S.players[i].role ? S.players[i].role.team : '';
      return kind === 2 ? (t === 'demon' ? 1 : 0) : kind === 1 ? (t === 'demon' ? 2 : t === 'minion' ? 1 : 0) : 0;
    };
    idx.sort(function (a, b) { return rank(a) - rank(b) || a - b; });
    cer = { side: revSide, order: idx, shown: {}, now: -1 };
    drawCeremony();
  }
  function cerNext() { return cer.order.filter(function (i) { return !cer.shown[i]; })[0]; }
  function drawCeremony() {
    var left = cer.order.filter(function (i) { return !cer.shown[i]; }).length;
    var p = S.players[cer.now], r = p && p.role;
    var body = '<div class="gm-cerstage">' + (p
      ? '<span class="gm-token gm-cerbig ' + (r ? teamClass(r) : '') + '" data-key="big' + cer.now + '">' + tokenHTML(r) + '</span>' +
        '<b data-user-content>' + esc(p.name) + '</b><span class="gm-passname ' + (r ? teamClass(r) : '') + '" data-user-content>' + (r ? esc(r.name) : 'No character') + '</span>'
      : '<span class="gm-passname">' + (cer.side ? cer.side + ' wins' : 'The reveal') + '</span>') + '</div>' +
      '<div class="gm-cergrid">' + S.players.map(function (q, i) {
        var on = cer.shown[i];
        return '<button type="button" class="gm-cerseat' + (on ? ' on ' + (q.role ? teamClass(q.role) : '') : '') + (i === cer.now ? ' now' : '') + (q.isDead ? ' dead' : '') + '" data-key="cs' + i + (on ? 'o' : '') + '" data-act="x-cerpick" data-i="' + i + '"' + (on ? ' disabled' : '') + '>' +
          '<span class="gm-token gm-small">' + tokenHTML(on ? q.role : null, !on) + '</span><span data-user-content>' + esc(q.name) + '</span></button>';
      }).join('') + '</div>' +
      '<p class="gm-foot">' + (left ? btn('x-cernext', 'Next', 'gm-gold') + btn('x-cerall', 'Show all') : '') + btn('x-cerback', left ? 'Back' : 'Done', left ? '' : 'gm-gold') + '</p>';
    openModal(cer.side ? cer.side + ' wins' : 'The reveal', body, 'gm-cer');
  }
  function revealText(side) {
    var lines = [script.name + (side ? ': ' + side + ' wins' : '')];
    S.players.forEach(function (p, i) { lines.push((i + 1) + '. ' + p.name + ': ' + (p.role ? p.role.name : 'no character') + (p.isDead ? ' (dead)' : '')); });
    if (S.bluffs.some(Boolean)) lines.push('Bluffs: ' + S.bluffs.filter(Boolean).map(function (r) { return r.name; }).join(', '));
    return lines.join('\n');
  }

  function openHistory() {
    openModal('Vote log', S.history.length ? '<ol class="gm-log">' + S.history.map(function (h) {
      return '<li><b data-user-content>' + esc(h.nominator) + '</b> nominated <b data-user-content>' + esc(h.nominee) + '</b> (' + esc(h.type) + '): ' +
        h.votes.length + ' of ' + h.majority + ' needed' + (h.votes.length ? '. <span data-user-content>' + esc(h.votes.join(', ')) + '</span>' : '') + '</li>';
    }).join('') + '</ol><p class="gm-foot">' + btn('clearlog', 'Clear') + '</p>' : '<p>No votes yet.</p>', 'gm-narrow');
  }
  // Put a whole game (a file, or one off the shelf) on the table.
  function openGame(d) {
    return resolveScript(d.script).then(function (next) {
      endVote(); setScript(next); adopt(d); selection = null; forget(); ticks = {};
      changed(); toast('Game opened.');
    });
  }
  /* Saved games: copies of the game kept in this browser (menu: "Saved
     games"), to come back to or to try another way from the same point. */
  var SHELF = 'botc_grimoire_shelf', SHELF_MAX = 12;
  function shelf() {
    try { return (JSON.parse(localStorage.getItem(SHELF)) || []).filter(function (g) { return g && g.id && g.d && g.d.v === 1 && Array.isArray(g.d.players); }); }
    catch (e) { return []; }
  }
  function keepShelf(list) {
    try { localStorage.setItem(SHELF, JSON.stringify(list)); return true; }
    catch (e) { toast('This browser has no room to keep it. Save it to a file instead.'); return false; }
  }
  function openShelf() {
    var list = shelf();
    openModal('Saved games', (S.players.length ? '<p class="gm-foot gm-shelftop">' + btn('x-keep', 'Keep this game', 'gm-gold') + '</p>' : '') +
      (list.length ? '<ul class="gm-shelf">' + list.map(function (g) {
        return '<li><button type="button" class="gm-shelfopen" data-act="x-shelfopen" data-id="' + esc(g.id) + '"><b data-user-content>' + esc(g.name) + '</b>' +
          '<small data-user-content>' + esc((g.d.script && g.d.script.name) || '') + ', ' + g.d.players.length + ' players, ' + esc(String(g.at || '').slice(0, 10)) + '</small></button>' +
          '<button type="button" class="gm-shelfdel" data-act="x-shelfdel" data-id="' + esc(g.id) + '" aria-label="Delete ' + esc(g.name) + '">' + MI.trash + '</button></li>';
      }).join('') + '</ul>' : '<p>Nothing kept yet.</p>') +
      '<p class="gm-aside">Kept in this browser only.</p>', 'gm-narrow');
  }
  /* Printing: the script's characters and both night sheets, black on
     white, built into #gm-print, which is all a printer sees. */
  function printSheets() {
    var el = $('gm-print');
    if (!el) { el = document.createElement('div'); el.id = 'gm-print'; document.body.appendChild(el); }
    var sheets = nightSheets([]);
    var teams = [['townsfolk', 'Townsfolk'], ['outsider', 'Outsiders'], ['minion', 'Minions'], ['demon', 'Demons'], ['traveller', 'Travellers']];
    var all = script.roles.concat(S.fabled);
    var named = { '@dusk': 'Dusk', '@dawn': 'Dawn' };
    // A printed sheet is for any table: the info steps are on it whatever
    // the player count, with dusk and dawn at the ends.
    info.forEach(function (r) { if (!sheets.first.some(function (x) { return x.id === r.id; })) sheets.first.push(r); });
    sheets.first.sort(function (x, y) { return (x.firstNight || 0) - (y.firstNight || 0); });
    ['first', 'other'].forEach(function (id) { sheets[id] = [{ id: '@dusk' }].concat(sheets[id], [{ id: '@dawn' }]); });
    function night(id, title, key) {
      return '<section><h2>' + title + '</h2><ol>' + sheets[id].map(function (r) {
        return '<li><i></i><b>' + esc(named[r.id] || r.name) + '</b>' + (r[key] ? ' <span>' + esc(String(r[key]).replace(/:reminder:/g, '').replace(/\*/g, '')) + '</span>' : '') + '</li>';
      }).join('') + '</ol></section>';
    }
    var jx = jinxes(script.roles);
    el.innerHTML = '<section><h1>' + esc(script.name) + '</h1>' + (script.author ? '<p class="gp-by">by ' + esc(script.author) + '</p>' : '') +
      teams.map(function (t) {
        var list = all.filter(function (r) { return r.team === t[0]; });
        return list.length ? '<h3>' + t[1] + '</h3><dl>' + list.map(function (r) { return '<dt>' + esc(r.name) + '</dt><dd>' + esc(r.ability) + '</dd>'; }).join('') + '</dl>' : '';
      }).join('') +
      (jx.length ? '<h3>Jinxes</h3><dl>' + jx.map(function (j) { return '<dt>' + esc(j.a.name) + ' and ' + esc(j.b.name) + '</dt><dd>' + esc(j.text) + '</dd>'; }).join('') + '</dl>' : '') +
      '<p class="gp-foot">botchomebrew.wiki</p></section>' +
      night('first', 'First Night', 'firstNightReminder') + night('other', 'Other Nights', 'otherNightReminder');
    closeModal();
    setTimeout(function () { window.print(); }, 350);
  }
  /* Reminders with an end ("until dusk"): the phase count they are measured
     in, and the offer to take off the ones whose time is up. Only an offer,
     only in the Grimoire view; "Keep them" leaves the table as it is. */
  function phaseNo() { return S.day * 2 + (S.isNight ? 0 : 1); }
  function timeUp() { return H ? H.ending(S.players, S.isNight ? 'dusk' : 'dawn', phaseNo()) : []; }
  function openEnding() {
    var up = timeUp();
    if (!up.length || S.isPublic || $('gm-modal')) return;
    openModal('Ending now', '<ul class="gm-log">' + up.map(function (e) {
      var p = S.players[e.seat], r = p.reminders.filter(function (x) { return x.k === e.k; })[0];
      return '<li><b data-user-content>' + esc(r.name) + '</b> on <b data-user-content>' + esc(p.name) + '</b></li>';
    }).join('') + '</ul><div class="gm-ask">' + btn('x-endrem', 'Take them off', 'gm-gold') + btn('close', 'Keep them') + '</div>', 'gm-narrow');
  }
  function logGroups() {
    var out = [];
    S.log.forEach(function (e) {
      var name = e.n ? (e.d <= 1 ? 'First Night' : 'Night ' + e.d) : !e.d ? 'Setup' : e.d === 1 ? 'First Day' : 'Day ' + e.d;
      if (!out.length || out[out.length - 1].name !== name) out.push({ name: name, lines: [] });
      out[out.length - 1].lines.push(e.t);
    });
    return out;
  }
  function openLog() {
    openModal('Game log', logGroups().map(function (g) {
      return '<h4 class="gm-loghead">' + g.name + '</h4><ol class="gm-log">' + g.lines.map(function (t) {
        return '<li data-user-content>' + esc(t) + '</li>'; }).join('') + '</ol>';
    }).join('') + '<p class="gm-foot">' + btn('x-copylog', 'Copy as text') + btn('x-clearlog', 'Clear') + '</p>', 'gm-narrow');
  }
  function openMore() {
    var n = S.players.length, it = menuItem;
    openModal('Grimoire', menuGroups([
      [it('scripts', 'script', 'Script: <span data-user-content>' + esc(script.name) + '</span>'), it('add', 'add', 'Add seat'),
        L.nonTravellers(S.players) >= 5 ? it('assign', 'deal', 'Assign characters') : '', n > 2 ? it('x-shuffle', 'shuffle', 'Shuffle seats') : ''],
      [!S.isPublic && hasRoles() ? it('x-pass', 'show', 'Pass the phone round') : '', !S.isPublic && hasRoles() ? it('x-end', 'vote', 'End the game') : ''],
      [!S.isPublic ? it('m-card', 'card', 'Show a message') : '', it('x-timer', 'timer', 'Timer'), it('x-numbers', 'numbers', S.numbers ? 'Hide night numbers' : 'Show night numbers'),
        !S.isPublic && hasRoles() ? it('x-links', 'swap', 'Effect lines: ' + (linksOff ? 'off' : links ? 'always' : 'on hover')) : '',
        !S.isPublic && S.players.some(function (q) { return q.cause; }) ? it('x-causes', 'dead', 'Causes of death: ' + (causes ? 'shown' : 'hidden')) : '',
        S.history.length ? it('x-log', 'log', 'Vote log') : '', S.log.length ? it('x-gamelog', 'log', 'Game log') : '', stamps.length ? it('x-stamps', 'log', 'Go back to') : ''],
      [n ? it('x-copy', 'copy', 'Copy the Town Square as text') + it('x-copygrim', 'copy', 'Copy the Grimoire as text') : '',
        n ? it('x-savefile', 'save', 'Save the game to a file' + (unsaved ? '<small> (not kept by this browser)</small>' : '')) : '', it('x-loadfile', 'open', 'Open a game file'), it('x-shelf', 'save', 'Saved games'), script.roles.length ? it('x-print', 'script', 'Print the sheets') : ''],
      [it('x-focus', 'focus', focus ? 'Show the wiki bar' : 'Hide the wiki bar'), script.look ? it('x-plain', 'focus', plain ? 'Use the script\'s look' : 'Plain table') : '', fine.matches ? it('x-keys', 'keys', 'Keyboard shortcuts') : ''],
      [hasRoles() || S.fabled.length ? it('x-clearroles', 'strip', 'Clear characters', 'gm-danger') : '', n ? it('x-clear', 'trash', 'Clear all', 'gm-danger') : '']
    ]) + '<p class="gm-credit">Rules from <a href="https://github.com/bra1n/townsquare" target="_blank" rel="noopener">Town Square</a> by bra1n, <a href="assets/grimoire-LICENSE.txt">GPL-3.0</a>.</p>', 'gm-narrow');
  }

  /* The scripts of the Script Builder: the open one, then My Scripts. Signed
     in, the account's list too (/api/my-scripts), as this device may never
     have opened the builder; of two copies the newer one is offered. */
  var mine = [];
  function loadMine() {
    return builderKeys().then(function (at) {
      var open = list(readJSON(at.key('botc_script'), [])), meta = readJSON(at.key('botc_script_meta'), {}), saved = readJSON(at.key('botc_script_library'), []);
      function done(more) {
        var by = Object.create(null);
        (Array.isArray(saved) ? saved : []).concat(more).forEach(function (e) {
          if (!e || !e.id || !list(e.chars).length) return;
          if (!by[e.id] || (Number(e.updated) || 0) > (Number(by[e.id].updated) || 0)) by[e.id] = e;
        });
        if (meta.libId) delete by[meta.libId];
        mine = (open.length ? [{ chars: open, meta: meta, open: true }] : []).concat(Object.keys(by).map(function (k) { return by[k]; })
          .sort(function (a, b) { return (Number(b.updated) || 0) - (Number(a.updated) || 0); }));
      }
      done([]);
      if (!at.owner) return;
      return fetch('/api/my-scripts', { credentials: 'same-origin' }).then(function (r) { return r.ok ? r.json() : null; }).then(function (d) {
        if (d && String(d.owner) === at.owner && Array.isArray(d.scripts)) done(d.scripts);
      }).catch(function () {});
    });
  }
  function drawMine() {
    var el = $('gm-mine');
    if (!el) return;
    el.innerHTML = mine.length ? '<h3>My Scripts</h3><div class="gm-group">' + mine.map(function (e, i) {
      return '<button type="button" class="gm-item" data-act="builder" data-i="' + i + '"><span class="gm-ii">' + MI.log + '</span><span><span data-user-content>' + esc(obj(e.meta).name || 'Untitled script') +
        '</span> <small>' + (e.open ? 'Open in the Script Builder, ' : '') + e.chars.length + ' characters</small></span></button>';
    }).join('') + '</div>' : '';
  }
  var scripts = null;
  function openScripts() {
    openModal('Script', '<div class="gm-menu"><div class="gm-group">' + EDITIONS.map(function (e) {
      return '<button type="button" class="gm-item" data-act="edition" data-id="' + e[0] + '"><span class="gm-ii">' + MI.script + '</span><span>' + e[1] + '</span></button>';
    }).join('') + '</div></div><div id="gm-mine" class="gm-menu"></div>' +
      '<h3>Scripts and collections</h3><div class="gm-bar"><input type="search" id="gm-find" class="gm-input" placeholder="Search by name or author" aria-label="Search scripts and collections" autocomplete="off"></div>' +
      '<div id="gm-found" class="gm-menu"></div>' +
      '<h3>Script JSON</h3><p class="gm-foot"><label class="gm-btn">Upload a file<input type="file" id="gm-file" accept=".json,application/json" hidden></label></p>' +
      '<p id="gm-script-msg" class="gm-warn" hidden></p>');
    function show() {
      var rows = scripts ? window.ToolShell.findPages(scripts, $('gm-find').value).slice(0, 40) : [];
      $('gm-found').innerHTML = scripts ? (rows.length ? '<div class="gm-group">' : '') + rows.map(function (s) {
        return '<button type="button" class="gm-item" data-act="' + (s.type === 'collection' ? 'collection' : 'wiki') + '" data-id="' + esc(s.key) + '"><span class="gm-ii">' + MI.script + '</span><span><span data-user-content>' + esc(s.name) +
          '</span> <small>' + (s.type === 'collection' ? 'Collection' : 'Script') + (s.author ? ', <span data-user-content>' + esc(s.author) + '</span>' : '') + '</small></span></button>';
      }).join('') + (rows.length ? '</div>' : '<p class="gm-none">Nothing matches that.</p>') : '<p class="gm-none">Loading…</p>';
    }
    $('gm-find').addEventListener('input', show);
    $('gm-file').addEventListener('change', function () {
      var f = this.files && this.files[0];
      if (!f) return;
      f.text().then(function (text) {
        var data = JSON.parse(text);
        if (!Array.isArray(data)) throw new Error('not a script');
        var next = customScript(data, f.name.replace(/\.json$/i, ''));
        if (!next.roles.length) throw new Error('empty');
        selection = null; useScript(next); closeModal();
      }).catch(function () { scriptMsg('That file is not a script JSON.'); });
    });
    show();
    drawMine();
    loadMine().then(drawMine);
    if (!scripts) {
      window.ToolShell.wikiPages().then(function (rows) {
        scripts = rows;
        if ($('gm-find')) show();
      }).catch(function () { if ($('gm-found')) $('gm-found').innerHTML = '<p class="gm-warn">The script list could not be loaded.</p>'; });
    }
  }
  function scriptMsg(text) { var m = $('gm-script-msg'); if (m) { m.textContent = text; m.hidden = false; } }
  function pickScript(d) {
    scriptMsg('Loading…');
    resolveScript(d).then(function (next) {
      if (!next.roles.length) { scriptMsg('That script has no characters.'); return; }
      selection = null; useScript(next); closeModal();
    }).catch(function () { scriptMsg('That script could not be loaded.'); });
  }

  function asText(grim) {
    var t = L.teams(S.players);
    var lines = [script.name + ' (' + phaseName() + ')'];
    S.players.forEach(function (p, i) {
      var bits = [p.isDead ? (p.isVoteless ? 'dead, no vote' : 'dead, has vote') : 'alive'];
      if (grim && p.role) bits.unshift(p.role.name);
      if (grim && p.reminders.length) bits.push(p.reminders.map(function (r) { return r.name; }).join(', '));
      if (grim && p.cause) bits.push('died to the ' + p.cause.name);
      if (grim && p.claim) bits.push('claims ' + p.claim.name);
      if (grim && p.note) bits.push('note: ' + p.note.replace(/\s+/g, ' '));
      lines.push((i + 1) + '. ' + p.name + (S.marked === i ? ' [marked]' : '') + ' (' + bits.join('; ') + ')');
    });
    lines.push(t.alive + ' alive, ' + t.votes + ' votes, ' + Math.ceil(t.alive / 2) + ' to execute');
    if (grim && S.bluffs.some(Boolean)) lines.push('Bluffs: ' + S.bluffs.filter(Boolean).map(function (r) { return r.name; }).join(', '));
    return lines.join('\n');
  }
  function toast(text) {
    var t = $('gm-toast');
    if (toast.fade) { toast.fade.onfinish = null; toast.fade.cancel(); toast.fade = null; }
    t.textContent = text;
    if (t.hidden) { t.hidden = false; fx(t, [{ opacity: 0, translate: '0 20px' }, { opacity: 1, translate: '0 0' }], { duration: 300 }); }
    else fx(t, [{ scale: '1.06' }, { scale: '1' }], { duration: 240 });
    clearTimeout(toast.timer);
    toast.timer = setTimeout(function () {
      var a = toast.fade = fx(t, [{ opacity: 1 }, { opacity: 0, translate: '0 12px' }], { duration: 260, easing: 'ease-in', fill: 'forwards' });
      if (a) a.onfinish = function () { t.hidden = true; a.cancel(); toast.fade = null; }; else t.hidden = true;
    }, 2600);
  }

  /* ── actions ── */
  function stopSweep() { if (sweep) clearTimeout(sweep.timer); sweep = null; }
  // One beat of a vote: the count of three, then a seat at a time.
  function sweepTick() {
    if (!S.nomination || !sweep) return stopSweep();
    if (sweep.paused) return;
    if (sweep.n) sweep.n--;
    else if (sweep.k >= S.players.length - 1) { sweep.done = true; drawBoard(); return; }
    else sweep.k++;
    if (!sweep.n && sweep.k >= S.players.length - 1) sweep.done = true;
    drawBoard();
    if (!sweep.done) sweep.timer = setTimeout(sweepTick, sweep.n ? 1000 : SPEEDS[speed][0]);
  }
  function pauseSweep(on) {
    if (!sweep || sweep.done || sweep.paused === on) return;
    sweep.paused = on; clearTimeout(sweep.timer);
    if (!on) sweep.timer = setTimeout(sweepTick, sweep.n ? 1000 : SPEEDS[speed][0]);
    drawBoard();
  }
  // A vote left running behind another tab would be over on return.
  document.addEventListener('visibilitychange', function () { if (document.hidden) pauseSweep(true); });
  function endVote() { stopSweep(); S.nomination = null; S.votes = []; pending = null; }
  function seatTapped(i) {
    if (pending) {
      var from = pending.from, kind = pending.kind, pending0 = pending;
      pending = null;
      if (kind === 'give') {
        // One reminder a tap, until every player the character picks has one.
        var given = newReminder(pending0.role, pending0.name);
        if (pending0.until) { given.until = pending0.until; given.at = phaseNo(); }
        S.players[i].reminders.push(given);
        if (pending0.left > 1) pending = Object.assign({}, pending0, { left: pending0.left - 1 });
        return changed();
      }
      if (from === i && kind !== 'nominate') return changed();
      if (kind === 'nominate') { S.nomination = [from, i]; S.votes = []; }
      if (kind === 'swap') {
        S.nomination = L.nominationAfterSwap(S.nomination, from, i);
        if (S.marked === from) S.marked = i; else if (S.marked === i) S.marked = from;
        var v = S.votes[from]; S.votes[from] = S.votes[i]; S.votes[i] = v;
        L.swap(S.players, from, i);
      }
      if (kind === 'move') moveSeat(from, i);
      return changed();
    }
    if (S.nomination) {
      if (!L.canVote(S.players[i], S.players[S.nomination[1]])) return toast(S.players[i].name + ' has no vote token.');
      S.votes[i] = !S.votes[i];
      return changed();
    }
    return false;
  }
  function moveSeat(from, i) {
    S.nomination = L.nominationAfterMove(S.nomination, from, i);
    S.marked = S.marked < 0 ? -1 : L.nominationAfterMove([S.marked], from, i)[0];
    while (S.votes.length < S.players.length) S.votes.push(false);
    L.move(S.votes, from, i);
    L.move(S.players, from, i);
  }
  function removeSeat(i) {
    stopSweep();
    S.nomination = L.nominationAfterRemove(S.nomination, i);
    if (!S.nomination) S.votes = []; else S.votes.splice(i, 1);
    S.marked = S.marked === i ? -1 : S.marked > i ? S.marked - 1 : S.marked;
    if (pending && pending.from === i) pending = null;
    else if (pending && pending.from > i) pending.from--;
    S.players.splice(i, 1); selection = null; changed();
  }
  var ACT = {
    close: function () { var done = modalDone; closeModal(); if (done) done(null); },
    yes: function () { var done = modalDone; closeModal(); if (done) done(true); },
    cancel: function () { pending = null; changed(); },
    // The middle of a disc: what can be done with this seat.
    token: function (el) { var i = +el.dataset.i; if (seatTapped(i) === false) openSeat(i); },
    // The top of a disc: the shroud.
    shroud: function (el) {
      var i = +el.dataset.i;
      if (seatTapped(i) !== false) return;
      setStatus(i, S.isPublic);
      changed();
    },
    // The nameplate: the name.
    seat: function (el) { var i = +el.dataset.i; if (seatTapped(i) === false) { target = i; ACT['m-rename'](); } },
    rem: function (el) { S.players[+el.dataset.i].reminders.splice(+el.dataset.k, 1); changed(); },
    addrem: function (el) { openReminders(+el.dataset.i); },
    ptab: function (el) {
      pk.tab = +el.dataset.i; drawPicker();
      fx($('gm-pgrid'), [{ opacity: 0, translate: '0 8px' }, { opacity: 1, translate: '0 0' }], { duration: 240 });
    },
    pickrem: function (el) {
      var rem = openReminders.found[+el.dataset.k], p = S.players[target];
      if (rem.role !== 'custom') { p.reminders.push(newReminder(rem.role, rem.name)); closeModal(); return changed(); }
      ask('Custom note', '').then(function (text) {
        if (text) { p.reminders.push(newReminder('custom', text)); changed(); }
      });
    },
    setrole: function (el) {
      var role = byId[el.dataset.id] || null;
      if (pass && pass.pick >= 0) { if (role) pass.as[S.players[pass.pick].k] = role; pass.pick = -1; return openPassPrep(); }
      if (causing && target >= 0) { causing = false; S.players[target].cause = role; closeModal(); return changed(); }
      if (claiming && target >= 0) { claiming = false; S.players[target].claim = role; closeModal(); return changed(); }
      if (target < 0) S.bluffs[-target - 1] = role; else S.players[target].role = role;
      closeModal(); changed();
    },
    bluff: function (el) { openRolePicker(-1 - (+el.dataset.i)); },
    showbluffs: function () { showBluffs(); },
    // Help only: fill the empty bluff slots with good characters nobody holds.
    suggestbluffs: function () { S.bluffs = H.bluffs(script.roles, S.players, S.bluffs); changed(); },
    about: function (el) { var r = byId[el.dataset.id]; if (r) openAbout(r, -1); },
    fable: function () {
      var free = script.fabled.filter(function (r) { return S.fabled.indexOf(r) < 0; });
      openPicker('Fabled and Loric', [
        { label: 'Fabled', items: free.filter(function (r) { return r.team === 'fabled'; }) },
        { label: 'Loric', items: free.filter(function (r) { return r.team !== 'fabled'; }) }
      ], function (r) { return pickHTML(r, 'addfable'); }, roleText);
    },
    addfable: function (el) { var r = byId[el.dataset.id]; if (r) S.fabled.push(r); closeModal(); changed(); },
    unfable: function (el) { S.fabled.splice(+el.dataset.i, 1); changed(); },
    add: function () {
      if (S.players.length >= L.MAX_PLAYERS) { closeModal(); return toast(L.MAX_PLAYERS + ' seats at most.'); }
      ask('Name for seat ' + (S.players.length + 1), '').then(function (name) {
        if (!name) return;
        S.players.push(newSeat(name)); selection = null; changed();
        ACT.add();
      });
    },
    assign: function () { openAssign(); },
    sel: function (el) {
      Object.keys(selection).forEach(function (team) {
        selection[team].forEach(function (e) {
          if (e.role.id !== el.dataset.id) return;
          if (locking) { e.locked = !(e.locked && e.selected); if (!e.selected) e.selected = 1; return; }
          e.selected = multiple ? (e.selected >= 3 ? 0 : e.selected + 1) : (e.selected ? 0 : 1);
          if (!e.selected) e.locked = false;
        });
      });
      openAssign();
    },
    multi: function (el) { multiple = el.checked; },
    reshuffle: function () { if (locked()) reroll(); else selection = null; openAssign(); },
    locking: function () { locking = !locking; openAssign(); },
    deal: function () { if (L.assignRoles(S.players, selection)) { closeModal(); changed(); toast('Characters assigned.'); } },
    // An edge tab: closed, then the short index, then in full, then closed.
    sheet: function (el) {
      var id = el.dataset.id;
      if (sheet.id !== id) sheet = { id: id, full: false };
      else if (!sheet.full) sheet.full = true;
      else sheet = { id: '', full: false };
      draw();
    },
    closesheet: function () { sheet = { id: '', full: false }; draw(); },
    growsheet: function () { if (sheet.id) { sheet.full = !sheet.full; draw(); } },
    tray: function (el) { tray = tray === el.dataset.id ? '' : el.dataset.id; draw(); },
    tick: function (el) {
      var k = sheet.id + el.dataset.id; ticks[k] = !ticks[k];
      drawPaper(); drawBoard();
      // Keep the step now due in view.
      var now = $('gm-paper').querySelector('li.now'), paper = $('gm-paper');
      if (ticks[k] && now) {
        var r = now.getBoundingClientRect(), b = paper.getBoundingClientRect();
        if (r.bottom > b.bottom - 20 || r.top < b.top) paper.scrollBy({ top: r.top - b.top - b.height / 3, behavior: moving() ? 'smooth' : 'auto' });
      }
    },
    scripts: function () { openScripts(); },
    edition: function (el) { pickScript({ kind: 'edition', id: el.dataset.id }); },
    builder: function (el) { var e = mine[+el.dataset.i]; if (e) pickScript({ kind: 'builder', chars: e.chars, meta: obj(e.meta) }); },
    collection: function (el) { pickScript({ kind: 'collection', id: el.dataset.id }); },
    wiki: function (el) { pickScript({ kind: 'wiki', slug: el.dataset.id }); },
    view: function () { S.isPublic = !S.isPublic; changed(); },
    phase: function () {
      if (S.players.length) stamp();
      if (S.isNight) S.isNight = false; else { S.day++; S.isNight = true; }
      ticks = {}; changed(); phaseCard();
      if (!S.isPublic && timeUp().length) setTimeout(openEnding, 1200);
    },
    phaseback: function () {
      if (S.isNight) { S.isNight = false; S.day--; } else if (S.day) S.isNight = true;
      ticks = {}; changed();
    },
    more: function () { openMore(); },
    undo: function () { travel(undos, redos); },
    redo: function () { travel(redos, undos); },
    block: function () { S.marked = S.marked === S.nomination[1] ? -1 : S.nomination[1]; changed(); },
    // Start: a count of three, then the hand goes round from the seat after
    // the nominee.
    startvote: function () {
      stopSweep();
      sweep = { k: 0, n: 3, paused: false, done: false };
      sweep.timer = setTimeout(sweepTick, 1000);
      drawBoard();
    },
    pausevote: function () { if (sweep) pauseSweep(!sweep.paused); },
    votespeed: function () {
      speed = (speed + 1) % SPEEDS.length;
      try { localStorage.setItem('botc_grimoire_speed', speed); } catch (e) {}
      drawBoard();
    },
    resetvote: function () { stopSweep(); S.votes = []; changed(); },
    finish: function () {
      var h = L.historyEntry(S.players, S.nomination, S.votes), nominee = S.nomination[1];
      h.day = S.day; h.ak = S.players[S.nomination[0]].k; h.bk = S.players[nominee].k;
      S.history.push(h);
      note(h.nominator + ' nominated ' + h.nominee + (h.type === 'Exile' ? ' for exile' : '') + ': ' + h.votes.length +
        (h.votes.length === 1 ? ' vote, ' : ' votes, ') + h.majority + ' needed' + (S.marked === nominee ? '. On the block.' : '.'));
      endVote(); changed();
    },
    novote: function () { endVote(); changed(); },
    clearlog: function () { S.history = []; closeModal(); changed(); },
    'm-role': function () { openRolePicker(target); },
    'm-rem': function () { openReminders(target); },
    'm-cause': function () { openCause(target); },
    'x-causes': function () {
      causes = !causes;
      try { if (causes) localStorage.removeItem('botc_grimoire_causes'); else localStorage.setItem('botc_grimoire_causes', '0'); } catch (e) {}
      draw(); openMore();
    },
    'm-dead': function () {
      setStatus(target, false);
      closeModal(); changed();
    },
    'm-ghost': function () { var p = S.players[target]; p.isVoteless = !p.isVoteless; closeModal(); changed(); },
    'x-pass': function () { startPass(); },
    'p-as': function (el) {
      pass.pick = +el.dataset.i;
      var held = {};
      S.players.forEach(function (p) { if (p.role) held[p.role.id] = true; });
      openPicker('What ' + S.players[pass.pick].name + ' sees', [{ label: 'Not in play', items: script.roles.filter(function (r) { return !held[r.id]; }) }, { label: 'All', items: script.roles }],
        function (r) { return pickHTML(r, 'setrole', r === pass.as[S.players[pass.pick].k]); }, roleText);
    },
    'p-go': function () { passGo(); },
    'p-show': function () { passShow(); },
    'p-next': function () { passNext(); },
    'x-close': function () { closeModal(); },
    'x-end': function () { openReveal(''); },
    'x-reveal': function (el) { openReveal(el.dataset.id); },
    'x-ceremony': function (el) { startCeremony(+el.dataset.id || 0); },
    'x-cernext': function () { var i = cer ? cerNext() : null; if (i != null) { cer.shown[i] = true; cer.now = i; drawCeremony(); } },
    'x-cerpick': function (el) { var i = +el.dataset.i; if (cer && !cer.shown[i]) { cer.shown[i] = true; cer.now = i; drawCeremony(); } },
    'x-cerall': function () { if (!cer) return; cer.order.forEach(function (i) { cer.shown[i] = true; }); cer.now = -1; drawCeremony(); },
    'x-cerback': function () { var side = cer ? cer.side : ''; cer = null; openReveal(side); },
    'x-copyreveal': function (el) { copy(revealText(el.dataset.id || '')); },
    'm-about': function () { openAbout(S.players[target].role, target); },
    'm-back': function () { openSeat(target); },
    'm-show': function () { showCharacter(S.players[target].role); },
    'm-nominate': function () { closeModal(); pending = { kind: 'nominate', from: target }; changed(); },
    'm-move': function () { closeModal(); pending = { kind: 'move', from: target }; changed(); },
    'm-swap': function () { closeModal(); pending = { kind: 'swap', from: target }; changed(); },
    'm-claim': function () { openClaim(target); },
    'm-give0': function () { giveStep(0); }, 'm-give1': function () { giveStep(1); }, 'm-give2': function () { giveStep(2); },

    'm-note': function () {
      var p = S.players[target];
      askLong('Note on ' + p.name, p.note).then(function (text) { if (text !== null) { p.note = text.slice(0, NOTE_MAX); changed(); } });
    },
    'm-card': function () { openCard(); },
    'c-say': function (el) { card.text = PHRASES[+el.dataset.k]; openCard(); },
    'c-num': function (el) { card.text = /^(You learn|This player is)?$/.test(card.text) ? (card.text ? card.text + ' ' : '') + el.dataset.k : el.dataset.k; openCard(); },
    'c-role': function () {
      openPicker('Character to show', [{ label: 'This script', items: script.roles }, { label: 'Other Travellers', items: otherTravellers }],
        function (r) { return pickHTML(r, 'c-pick'); }, roleText);
    },
    'c-pick': function (el) { var r = byId[el.dataset.id]; if (r && card.roles.length < 3) card.roles.push(r); openCard(); },
    'c-unrole': function (el) { card.roles.splice(+el.dataset.k, 1); openCard(); },
    'c-clear': function () { card = null; openCard(); },
    'c-show': function () { if (card.text || card.roles.length) showCard(); },
    'c-back': function () { openCard(); },
    'x-keys': function () { openKeys(); },
    'x-focus': function () { closeModal(); setFocus(!focus); },
    'x-plain': function () {
      plain = !plain; closeModal();
      try { if (plain) localStorage.setItem('botc_grimoire_plain', '1'); else localStorage.removeItem('botc_grimoire_plain'); } catch (e) {}
      draw();
    },
    // On hover, then always, then off.
    'x-links': function () {
      if (linksOff) linksOff = false; else if (links) { links = false; linksOff = true; } else links = true;
      try { if (links) localStorage.setItem('botc_grimoire_links', '1'); else if (linksOff) localStorage.setItem('botc_grimoire_links', '0'); else localStorage.removeItem('botc_grimoire_links'); } catch (e) {}
      drawLinks(); openMore();
    },
    'm-rename': function () {
      var p = S.players[target];
      ask('Player name', p.name).then(function (name) { if (name) { p.name = name; changed(); } });
    },
    'm-pronouns': function () {
      var p = S.players[target];
      ask('Pronouns', p.pronouns).then(function (text) { if (text !== null) { p.pronouns = text; changed(); } });
    },
    'm-remove': function () {
      var i = target, p = S.players[i];
      sure('Remove ' + p.name + '?', 'Remove').then(function (ok) { if (ok) removeSeat(i); });
    },
    'x-log': function () { openHistory(); },
    'x-gamelog': function () { openLog(); },
    'x-endrem': function () {
      timeUp().forEach(function (e) {
        var p = S.players[e.seat];
        p.reminders = p.reminders.filter(function (x) { return x.k !== e.k; });
      });
      closeModal(); changed();
    },
    'x-shelf': function () { openShelf(); },
    'x-print': function () { printSheets(); },
    'x-keep': function () {
      ask('Name this game', script.name + ', ' + phaseName()).then(function (name) {
        if (!name) return openShelf();
        var list = shelf();
        list.unshift({ id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), name: String(name).slice(0, 60), at: new Date().toISOString(), d: gameData() });
        if (keepShelf(list.slice(0, SHELF_MAX))) toast('Game kept.');
        openShelf();
      });
    },
    'x-shelfopen': function (el) {
      var g = shelf().filter(function (x) { return x.id === el.dataset.id; })[0];
      if (!g) return;
      closeModal();
      openGame(g.d).catch(function () { changed(); toast('That game could not be opened.'); });
    },
    'x-shelfdel': function (el) {
      var id = el.dataset.id;
      sure('Delete this saved game?', 'Delete').then(function (ok) {
        if (ok) keepShelf(shelf().filter(function (x) { return x.id !== id; }));
        openShelf();
      });
    },
    'x-stamps': function () { openStamps(); },
    'x-stamp': function (el) {
      var x = stamps[+el.dataset.i], view = S.isPublic;
      if (!x) return;
      closeModal(); stopSweep(); selection = null;
      adopt(JSON.parse(JSON.stringify(x.d)));
      S.isPublic = view; ticks = {}; changed();
    },
    'x-copylog': function () { copy(logGroups().map(function (g) { return g.name + '\n' + g.lines.map(function (t) { return '- ' + t; }).join('\n'); }).join('\n\n')); },
    'x-clearlog': function () { S.log = []; closeModal(); changed(); },
    // A game file is the saved game itself, so it opens on another device.
    'x-savefile': function () {
      closeModal();
      var day = new Date().toISOString().slice(0, 10);
      var a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([JSON.stringify(gameData(), null, 1)], { type: 'application/json' }));
      a.download = 'grimoire-' + String(script.name || 'game').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') + '-' + day + '.json';
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(function () { URL.revokeObjectURL(a.href); }, 4000);
      toast('Game saved.');
    },
    'x-loadfile': function () {
      closeModal();
      var input = document.createElement('input');
      input.type = 'file'; input.accept = '.json,application/json';
      input.addEventListener('change', function () {
        var f = input.files && input.files[0];
        if (!f) return;
        f.text().then(function (text) {
          var d = JSON.parse(text);
          if (!d || d.v !== 1 || !Array.isArray(d.players) || !d.players.every(function (p) { return p && typeof p === 'object'; })) throw new Error('not a game');
          return openGame(d);
        }).catch(function () { changed(); toast('That file is not a game file.'); });
      });
      input.addEventListener('cancel', function () { input.remove(); });
      input.hidden = true;
      document.body.appendChild(input);       // some phones drop the change event of a detached input
      input.addEventListener('change', function () { setTimeout(function () { input.remove(); }, 0); });
      input.click();
    },
    'x-copy': function () { copy(asText(false)); },
    'x-copygrim': function () { copy(asText(true)); },
    'x-numbers': function () { S.numbers = !S.numbers; closeModal(); changed(); },
    'x-timer': function () {
      openModal('Timer', '<div class="gm-ask gm-times-row">' + [1, 2, 3, 5, 8, 10].map(function (m) {
        return btn('t-set', m + ' min', m === 3 ? 'gm-gold' : 'gm-purple', ' data-m="' + m + '"');
      }).join('') + '</div>' + (clock ? '<p class="gm-foot">' + btn('t-stop', 'Stop the timer') + '</p>' : ''), 'gm-narrow');
    },
    't-set': function (el) { closeModal(); startClock(+el.dataset.m * 60); },
    't-stop': function () { closeModal(); stopClock(); },
    't-pause': function () {
      if (!clock || clock.left <= 0) return;
      if (clock.end) { clock.left = clock.end - Date.now(); clock.end = 0; }
      else clock.end = Date.now() + clock.left;
      drawClock();
    },
    'x-shuffle': function () {
      sure('Shuffle the seats?', 'Shuffle').then(function (ok) {
        if (!ok) return;
        endVote(); S.players = L.shuffled(S.players); S.marked = -1; changed();
      });
    },
    'x-clearroles': function () {
      sure('Clear every character and reminder?', 'Clear').then(function (ok) {
        if (!ok) return;
        pending = null;
        S.players = L.clearRoles(S.players).map(function (q, i) { return keyed(q, S.players[i].k); }); S.fabled = []; S.bluffs = [null, null, null]; S.day = 0; S.isNight = false; changed();
      });
    },
    'x-clear': function () {
      sure('Remove every seat?', 'Clear all').then(function (ok) {
        if (!ok) return;
        endVote();
        S.players = []; S.bluffs = [null, null, null]; S.fabled = [];
        stamps = []; keepStamps(); S.marked = -1; S.history = []; S.log = []; S.exec = null; S.day = 0; S.isNight = false; selection = null; changed();
      });
    }
  };
  /* A timer for the day's talk: not part of the game, not saved, not undone.
     It sits at the bottom left; a tap on it pauses, the cross stops it, and
     when the time is up it rings gold until stopped. */
  var clock = null;
  function startClock(sec) {
    stopClock(true);
    clock = { total: sec * 1000, left: sec * 1000, end: Date.now() + sec * 1000, timer: setInterval(tickClock, 250) };
    var el = $('gm-timer');
    el.hidden = false;
    fx(el, [{ opacity: 0, translate: '0 16px' }, { opacity: 1, translate: '0 0' }], { duration: 320 });
    drawClock();
  }
  function stopClock(quiet) {
    if (clock) clearInterval(clock.timer);
    clock = null;
    var el = $('gm-timer');
    if (el.hidden) return;
    var a = !quiet && fx(el, [{ opacity: 1 }, { opacity: 0, translate: '0 12px' }], { duration: 220, easing: 'ease-in' });
    if (a) a.onfinish = function () { if (!clock) el.hidden = true; }; else el.hidden = true;
  }
  function tickClock() {
    if (!clock || !clock.end) return;
    clock.left = Math.max(clock.end - Date.now(), 0);
    if (!clock.left) { clock.end = 0; clearInterval(clock.timer); toast('Time is up.'); }
    drawClock();
  }
  function drawClock() {
    var el = $('gm-timer');
    if (!clock) return;
    var sec = Math.ceil(clock.left / 1000), txt = Math.floor(sec / 60) + ':' + ('0' + sec % 60).slice(-2);
    if (!el.firstChild) {
      el.innerHTML = '<button type="button" class="gm-tbody" data-act="t-pause" aria-label="Pause or carry on"><b></b><i><i></i></i></button>' +
        '<button type="button" class="gm-tx" data-act="t-stop" aria-label="Stop the timer">' + ICON.close + '</button>';
    }
    var b = el.querySelector('b');
    if (b.textContent !== txt) b.textContent = txt;
    el.querySelector('i i').style.width = (clock.left / clock.total * 100).toFixed(2) + '%';
    el.classList.toggle('paused', !clock.end && clock.left > 0);
    el.classList.toggle('done', clock.left <= 0);
    el.classList.toggle('low', clock.left > 0 && clock.left <= 10000);
  }
  /* Night falls, day breaks: the new phase's name over the table for a
     moment, with the painted dusk or dawn from the night sheet. */
  function phaseCard() {
    var app = $('gm-app'), old = app.querySelector('.gm-phasecard');
    if (old) old.remove();
    if (!moving()) return;
    var said = plain ? '' : String((script.look || {})[S.isNight ? 'dusk' : 'dawn'] || '').slice(0, 40);
    var el = document.createElement('div');
    el.className = 'gm-phasecard';
    el.setAttribute('aria-hidden', 'true');
    el.innerHTML = '<img class="gm-pc-art" src="' + ART + 'night-' + (S.isNight ? 'dusk' : 'dawn') + '-v1.webp" alt="">' +
      '<div class="gm-pc-name">' + esc(phaseName()) + '</div>' +
      (said ? '<div class="gm-pc-said" data-user-content>' + esc(said) + '</div>' : '') +
      '<div class="gm-flo"><img src="' + ART + 'flourish-v2.webp" alt=""></div>';
    app.appendChild(el);
    var a = fx(el, [{ opacity: 0, scale: '0.8', filter: 'blur(6px)' }, { opacity: 1, scale: '1', filter: 'blur(0)', offset: 0.22 },
      { opacity: 1, scale: '1.02', filter: 'blur(0)', offset: 0.75 }, { opacity: 0, scale: '1.08', filter: 'blur(4px)' }], { duration: 2100, easing: 'ease-in-out', fill: 'forwards' });
    if (a) a.onfinish = function () { el.remove(); };
    var c = $('gm-board').querySelector('.gm-centre');
    if (c) fx(c, [{ opacity: 1 }, { opacity: 0.25, offset: 0.2 }, { opacity: 0.25, offset: 0.75 }, { opacity: 1 }], { duration: 2100, easing: 'ease-in-out' });
  }
  function copy(text) {
    closeModal();
    var done = function () { toast('Copied.'); };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, function () { toast('Could not copy.'); });
    else toast('Could not copy.');
  }

  /* The empty reminder slot shows only by the seat the pointer is on (or
     the slot itself, or that seat's reminders), so the table is not ringed
     with dashed circles. Touch has no hover: the seat menu adds one. */
  var hot = -1, hotTimer = 0;
  function showHot() {
    Array.prototype.forEach.call($('gm-board').querySelectorAll('.gm-rem-add'), function (b) { b.classList.toggle('near', +b.dataset.i === hot); });
  }
  document.addEventListener('pointerover', function (e) {
    if (e.pointerType === 'touch') return;
    var li = e.target.closest ? e.target.closest('#gm-paper li[data-role]') : null;
    var id = li && !S.isPublic ? li.dataset.role : '';
    if (id !== hoverRole) { hoverRole = id; drawBoard(); }
    var el = e.target.closest ? e.target.closest('#gm-board .gm-seat, #gm-board .gm-rem') : null;
    var i = el ? +el.dataset.i : -1;
    var st = e.target.closest ? e.target.closest('#gm-board .gm-seat') : null, si = st ? +st.dataset.i : -1;
    if (si !== linkSeat) { linkSeat = si; drawLinks(); }
    clearTimeout(hotTimer);
    if (i === hot) return;
    if (i < 0) { hotTimer = setTimeout(function () { hot = -1; showHot(); }, 450); return; }
    hot = i; showHot();
  });
  /* Dragging a token onto another seat moves the player there, as "Move to
     a seat" does. With a mouse it starts once the pointer has moved a
     little; on a touch screen after a short press, so a swipe still
     scrolls the page. While a choice or a vote is going on, tapping is
     what seats are for and nothing drags. A reminder dragged onto another
     seat moves to that player. */
  var drag = null, eatClick = false;
  function dropTarget(d, x, y) {
    var hit = document.elementFromPoint(x, y), seat = hit && hit.closest ? hit.closest('#gm-board .gm-seat') : null;
    // A reminder may also be dropped on another seat's reminders.
    var r = !seat && d.rem != null && hit && hit.closest ? hit.closest('#gm-board .gm-rem') : null;
    if (r) seat = document.querySelector('#gm-board .gm-seat[data-i="' + r.dataset.i + '"]');
    return seat && !seat.hasAttribute('data-gone') && +seat.dataset.i !== d.i ? seat : null;
  }
  function beginDrag() {
    if (!drag || drag.on) return;
    drag.on = true;
    drag.seat.classList.add('dragging');
    $('gm-app').classList.add('gm-dragging');
    if (navigator.vibrate && drag.touch) try { navigator.vibrate(12); } catch (e) {}
  }
  function endDrag(e, cancel) {
    var d = drag; drag = null;
    if (!d) return;
    clearTimeout(d.timer);
    $('gm-app').classList.remove('gm-dragging');
    Array.prototype.forEach.call(document.querySelectorAll('.gm-seat.droptarget'), function (el) { el.classList.remove('droptarget'); });
    if (!d.on) return;
    if (!d.moved) { d.seat.classList.remove('dragging'); if (held) drawBoard(); return; }
    eatClick = true; setTimeout(function () { eatClick = false; }, 0);
    var to = !cancel && e ? dropTarget(d, e.clientX, e.clientY) : null;
    d.seat.classList.remove('dragging');
    void d.seat.offsetWidth;                     // so the way back is a glide
    if (to && d.rem != null) {
      var got = S.players[d.i].reminders.splice(d.rem, 1)[0];
      if (got) S.players[+to.dataset.i].reminders.push(got);
      changed();
    }
    else if (to) { moveSeat(d.i, +to.dataset.i); changed(); }
    else { d.seat.style.translate = ''; if (held) drawBoard(); }
  }
  document.addEventListener('pointerdown', function (e) {
    var tok = e.target.closest ? e.target.closest('#gm-board .gm-seat > .gm-token') : null;
    // A reminder is dragged the same way, onto another seat.
    var rem = !tok && e.target.closest ? e.target.closest('#gm-board .gm-rem:not(.gm-rem-add)') : null;
    if (!(tok || rem) || e.button > 0 || pending || S.nomination || S.players.length < 2 || drag) return;
    drag = rem ? { i: +rem.dataset.i, rem: +rem.dataset.k, seat: rem } : { i: +tok.dataset.i, seat: tok.parentNode };
    drag.x = e.clientX; drag.y = e.clientY; drag.id = e.pointerId; drag.on = false; drag.touch = e.pointerType !== 'mouse';
    if (drag.touch) drag.timer = setTimeout(beginDrag, 380);
  });
  document.addEventListener('pointermove', function (e) {
    if (!drag || e.pointerId !== drag.id) return;
    var dx = e.clientX - drag.x, dy = e.clientY - drag.y, far = Math.sqrt(dx * dx + dy * dy);
    if (!drag.on) {
      if (drag.touch) { if (far > 10) { clearTimeout(drag.timer); drag = null; } return; }
      if (far < 7) return;
      beginDrag();
    }
    drag.moved = true;
    drag.seat.style.translate = dx.toFixed(1) + 'px ' + dy.toFixed(1) + 'px';
    var to = dropTarget(drag, e.clientX, e.clientY);
    Array.prototype.forEach.call(document.querySelectorAll('.gm-seat.droptarget'), function (el) { if (el !== to) el.classList.remove('droptarget'); });
    if (to) to.classList.add('droptarget');
  });
  document.addEventListener('pointerup', function (e) { if (drag && e.pointerId === drag.id) endDrag(e); });
  document.addEventListener('pointercancel', function (e) { if (drag && e.pointerId === drag.id) endDrag(e, true); });
  // Once a touch drag has begun, the finger moves the token, not the page.
  document.addEventListener('touchmove', function (e) { if (drag && drag.on) e.preventDefault(); }, { passive: false });
  document.addEventListener('contextmenu', function (e) { if (e.target.closest && e.target.closest('#gm-board .gm-token, #gm-board .gm-rem')) e.preventDefault(); });
  document.addEventListener('click', function (e) {
    if (eatClick) { e.preventDefault(); e.stopPropagation(); eatClick = false; return; }
    var el = e.target.closest ? e.target.closest('[data-act]') : null;
    if (el) {
      if (el.tagName === 'INPUT' && el.type === 'checkbox') return;
      if (el.disabled) return;
      var fn = ACT[el.dataset.act];
      if (fn) { e.preventDefault(); fn(el); }
      return;
    }
    if (e.target.id === 'gm-modal') ACT.close();
  });
  document.addEventListener('change', function (e) {
    if (e.target.dataset && e.target.dataset.act === 'multi') ACT.multi(e.target);
  });
  document.addEventListener('submit', function (e) {
    if (!e.target.dataset || e.target.dataset.form !== 'ask') return;
    e.preventDefault();
    var done = modalDone, text = e.target.querySelector('input,textarea').value.trim();
    closeModal();
    if (done) done(text);
  });
  // Escape closes the newest thing: a window, a choice in progress, a sheet, the tray.
  document.addEventListener('keydown', function (e) {
    var typing = e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.isContentEditable);
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !typing && !$('gm-modal') && !$('gm-app').hidden) {
      var k = e.key.toLowerCase();
      if (k === 'z' || k === 'y') { e.preventDefault(); return (k === 'y' || e.shiftKey) ? ACT.redo() : ACT.undo(); }
    }
    if (!typing && !e.ctrlKey && !e.metaKey && !e.altKey && !e.repeat && !e.isComposing && !$('gm-modal') && !$('gm-app').hidden) {
      var key = e.key.toLowerCase(), sheetOf = { c: 'chars', f: 'first', o: 'other' };
      // The bluffs and a message are the Storyteller's: no key opens them in front of the town.
      if (sheetOf[key]) return ACT.sheet({ dataset: { id: sheetOf[key] } });
      if (key === 'b') { if (!S.isPublic) ACT.tray({ dataset: { id: 'bluffs' } }); return; }
      if (key === 'm') { if (!S.isPublic) { e.preventDefault(); openCard(); } return; }
      if (key === 'v') return ACT.view();
      if (key === 't') return ACT['x-timer']();
      if (key === 'a') { e.preventDefault(); return ACT.add(); }
      // N: the night step now due is done.
      if (key === 'n') { var due = nightStep(); if (due) { e.preventDefault(); ACT.tick({ dataset: { id: due.id } }); } return; }
      if (key === '?') return openKeys();
    }
    if (e.key !== 'Escape') return;
    if ($('gm-modal')) return ACT.close();
    if (pending) return ACT.cancel();
    if (sheet.id) return ACT.closesheet();
    if (tray) { tray = ''; draw(); }
  });
  // A small official icon that is missing falls back to its original once.
  document.addEventListener('error', function (e) {
    var img = e.target;
    if (!img || img.tagName !== 'IMG' || !img.closest || !img.closest('.gm-app, .gm-modal')) return;
    var src = img.getAttribute('src');
    if (!src || FAILED[src]) { img.style.visibility = 'hidden'; return; }
    FAILED[src] = 1;
    if (img.closest('.gm-app')) { drawBoard(); drawEdges(); }
    else if (img.dataset.fb) img.src = img.dataset.fb;
    else img.style.visibility = 'hidden';
  }, true);
  var resizeTimer = 0;
  // A window resized is not something to animate: the table just fits again.
  window.addEventListener('resize', function () {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(function () {
      var app = $('gm-app');
      app.classList.add('gm-still');
      drawBoard();
      requestAnimationFrame(function () { requestAnimationFrame(function () { app.classList.remove('gm-still'); }); });
    }, 80);
  });

  /* ── start ── */
  function start() {
    var d = saved();
    var asked = new URLSearchParams(location.search);
    var want = asked.get('s') ? { kind: 'wiki', slug: asked.get('s') } : asked.get('c') ? { kind: 'collection', id: asked.get('c') }
      : asked.get('from') === 'builder' ? { kind: 'builder' } : (d && d.script) || { kind: 'edition', id: 'tb' };
    loadOfficials().then(function () {
      return resolveScript(want).catch(function () { toast('That script could not be loaded.'); return editionScript('tb'); });
    }).then(function (next) {
      setScript(next);
      if (d) adopt(d);
      $('gm-loading').hidden = true;
      $('gm-app').hidden = false;
      changed();
      if (asked.get('s') || asked.get('c') || asked.get('from')) history.replaceState(history.state, '', location.pathname);
    }).catch(function () {
      $('gm-loading').innerHTML = '<span>The Grimoire could not load. Reload the page to try again.</span>';
    });
  }
  start();
})();
