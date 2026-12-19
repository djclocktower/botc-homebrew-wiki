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
      setup: !!raw.setup, icon: icon,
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
  function isStory(role) { return role.team === 'fabled' || role.team === 'loric'; }

  /* Night positions. Every character is ranked by PageRender.nightItems, the
     list a script page prints, so a script's hand-arranged night order is the
     order here and the info steps sit where the wiki's data puts them. The
     rules then only ever compare numbers. */
  function rankNights() {
    var PR = window.PageRender;
    var all = Object.keys(byId).map(function (k) { return byId[k]; });
    info = [];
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
        if (role) { role[k[1]] = i + 1; if (it.r) role[k[2]] = it.r; }
      });
    });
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
  function rosterScript(base, slugs) {
    var roles = [], fabled = [], missing = 0;
    (slugs || []).forEach(function (slug) {
      var role = /^off-/.test(slug) ? officialById[slug.slice(4)] : (wikiBySlug[slug] ? makeRole(wikiBySlug[slug]) : null);
      if (!role) { missing++; return; }
      (isStory(role) ? fabled : roles).push(role);
    });
    return Object.assign({ roles: roles, fabled: fabled, missing: missing }, base);
  }
  function customScript(entries, name) {
    var got = L.customRoles(entries, function (id) { return officialById[id] || null; });
    function wrap(r) {
      if (r.src) return r;
      var c = Object.assign({}, r, { slug: 'x-' + r.id, isCustom: true });
      if (Array.isArray(c.jinxes)) c.jinxes = c.jinxes.map(function (j) { return Object.assign({}, j); });
      return makeRole(c);
    }
    return {
      kind: 'custom', json: entries,
      name: (got.meta && got.meta.name) || name || 'Custom script', author: (got.meta && got.meta.author) || '',
      roles: got.roles.map(wrap), fabled: got.fabled.map(wrap)
    };
  }
  // Rebuild the script a saved game names. Resolves to a script object.
  function resolveScript(d) {
    d = d || {};
    if (d.kind === 'custom' && Array.isArray(d.json)) return Promise.resolve(customScript(d.json, d.name));
    if (d.kind === 'builder') {
      return loadWiki().then(function () {
        var slugs = [];
        try { slugs = JSON.parse(localStorage.getItem('botc_script')) || []; } catch (e) {}
        var meta = {};
        try { meta = JSON.parse(localStorage.getItem('botc_script_meta')) || {}; } catch (e) {}
        return rosterScript({ kind: 'builder', name: meta.name || 'Script Builder', author: meta.author || '',
          nightOrder: meta.nightOrder || null, jinxEdits: meta.jinxEdits || null }, slugs);
      });
    }
    if (d.kind === 'wiki' && d.slug) {
      return Promise.all([
        loadWiki(),
        json('scripts.json?fields=browse'),
        fetch('/api/page?type=script&slug=' + encodeURIComponent(d.slug)).then(function (r) { return r.ok ? r.json() : null; })
          .catch(function () { return null; })
      ]).then(function (got) {
        var row = (got[1] || []).filter(function (s) { return s.slug === d.slug; })[0];
        var full = got[2] && (got[2].data || got[2].page || got[2]);
        if (!row && !(full && full.characters)) throw new Error('That script is not on the wiki.');
        row = row || full;
        return rosterScript({ kind: 'wiki', slug: d.slug, name: row.name || d.slug, author: row.author || '',
          nightOrder: full && full.nightOrder || null, jinxEdits: full && full.jinxEdits || null }, row.characters);
      });
    }
    return Promise.resolve(editionScript(d.id || 'tb'));
  }

  /* ── the game ── */
  var S = {
    players: [], bluffs: [null, null, null], fabled: [],
    isPublic: false, isNight: false, numbers: true,
    nomination: null, votes: [], marked: -1, history: []
  };
  var pending = null;            // {kind: 'move'|'swap'|'nominate', from}

  function save() {
    try {
      localStorage.setItem(STORE, JSON.stringify({
        v: 1,
        script: { kind: script.kind, id: script.id, slug: script.slug, name: script.name, json: script.json },
        players: S.players.map(function (p) {
          return { name: p.name, pronouns: p.pronouns, role: p.role ? p.role.id : '', reminders: p.reminders,
            isDead: p.isDead, isVoteless: p.isVoteless };
        }),
        bluffs: S.bluffs.map(function (r) { return r ? r.id : ''; }),
        fabled: S.fabled.map(function (r) { return r.id; }),
        isPublic: S.isPublic, isNight: S.isNight, numbers: S.numbers,
        nomination: S.nomination, votes: S.votes, marked: S.marked, history: S.history
      }));
    } catch (e) {}
  }
  function saved() {
    try { var d = JSON.parse(localStorage.getItem(STORE)); return d && d.v === 1 ? d : null; } catch (e) { return null; }
  }
  // Put a saved game (or the game in hand) onto the script now loaded:
  // a character the script does not have leaves its seat.
  function adopt(d) {
    S.players = (d.players || []).slice(0, L.MAX_PLAYERS).map(function (p) {
      var q = L.newPlayer(String(p.name || ''));
      q.pronouns = String(p.pronouns || '');
      q.role = byId[p.role && p.role.id ? p.role.id : p.role] || null;
      q.reminders = (Array.isArray(p.reminders) ? p.reminders : []).filter(function (r) { return r && r.name; })
        .map(function (r) { return { role: String(r.role || 'custom'), name: String(r.name) }; });
      q.isDead = !!p.isDead; q.isVoteless = !!p.isVoteless && q.isDead;
      return q;
    });
    S.bluffs = [0, 1, 2].map(function (i) { var b = (d.bluffs || [])[i]; return byId[b && b.id ? b.id : b] || null; });
    S.fabled = (d.fabled || []).map(function (f) { return byId[f && f.id ? f.id : f]; }).filter(Boolean);
    S.isPublic = !!d.isPublic; S.isNight = !!d.isNight; S.numbers = d.numbers !== false;
    var n = S.players.length;
    var nom = Array.isArray(d.nomination) && d.nomination.length === 2 &&
      d.nomination.every(function (x) { return x >= 0 && x < n; }) ? d.nomination : null;
    S.nomination = nom; S.votes = nom && Array.isArray(d.votes) ? d.votes : [];
    S.marked = d.marked >= 0 && d.marked < n ? d.marked : -1;
    S.history = Array.isArray(d.history) ? d.history.slice(-200) : [];
  }
  function useScript(next) {
    var keep = { players: S.players, bluffs: S.bluffs, fabled: S.fabled, isPublic: S.isPublic, isNight: S.isNight,
      numbers: S.numbers, nomination: S.nomination, votes: S.votes, marked: S.marked, history: S.history };
    setScript(next);
    adopt(keep);
    changed();
  }
  function changed() { save(); draw(); }

  /* ── drawing ── */
  var ICON = {
    close: '<svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true"><path d="M4 4l12 12M16 4L4 16" fill="none" stroke="currentColor" stroke-width="2.4"/></svg>',
    plus: '<svg viewBox="0 0 20 20" width="14" height="14" aria-hidden="true"><path d="M10 3v14M3 10h14" fill="none" stroke="currentColor" stroke-width="2.6"/></svg>',
    hand: '<svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true"><path d="M5 11V5h2v4h1V3h2v6h1V4h2v6h1V6h2v7c0 3-2 5-5 5H9c-2 0-3-1-4-3l-2-4 2-1z" fill="currentColor"/></svg>',
    skull: '<svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true"><path d="M10 2a7 7 0 0 0-4 12.7V17h8v-2.3A7 7 0 0 0 10 2zM7 11a1.6 1.6 0 1 1 0-3.2A1.6 1.6 0 0 1 7 11zm6 0a1.6 1.6 0 1 1 0-3.2 1.6 1.6 0 0 1 0 3.2z" fill="currentColor"/></svg>'
  };
  function iconImg(role, cls) {
    if (!role || !role.icon) return '';
    return '<img class="' + (cls || 'gm-ticon') + '" src="' + esc(role.icon) + '" alt="" decoding="async"' +
      (role.fallback ? ' data-fb="' + esc(role.fallback) + '"' : '') + '>';
  }
  /* A token as the official ones are printed: the frame, a leaf on the left
     if it acts on the first night and on the right if it acts on other
     nights, a leaf along the top per reminder, the flower if it changes the
     setup, and the name curved along the bottom edge. The art is the Token
     Tool's, in small copies (assets/grimoire/, made from assets/tokens/). */
  var ART = ROOT + 'assets/grimoire/';
  function leaf(name) { return '<img class="gm-leaf" src="' + ART + 'leaf-' + name + '-v1.webp" alt="" decoding="async">'; }
  function tokenHTML(role, hidden) {
    if (hidden || !role) return '<span class="gm-tface gm-blank"></span>';
    var n = Math.min(role.reminders.length, 6);
    var len = Math.max(String(role.name).length, 1);
    var size = Math.max(8.5, Math.min(17, 300 / len));
    return '<span class="gm-tface">' +
      (role.firstNight ? leaf('first') : '') + (role.otherNight ? leaf('other') : '') +
      (n ? leaf('top' + n) : '') + (role.setup ? leaf('setup') : '') + iconImg(role) +
      '<svg class="gm-tsvg" viewBox="0 0 150 150" aria-hidden="true"><text font-size="' + size.toFixed(1) +
      '"><textPath href="#gm-arc" startOffset="50%" text-anchor="middle">' + esc(role.name) + '</textPath></text></svg></span>';
  }
  function reminderIcon(rem) {
    var role = byId[rem.role];
    if (role) return iconImg(role, 'gm-ricon');
    return '<span class="gm-ricon gm-r' + (rem.role === 'good' || rem.role === 'evil' ? rem.role : 'note') + '"></span>';
  }

  // Night reminders write *TOKEN* for a token to show; bold is all that means here.
  function marks(text) { return esc(text).replace(/\*([^*\n]+)\*/g, '<b>$1</b>'); }

  var geo = { d: 90 };
  function measure() {
    var b = $('gm-board');
    var W = b.clientWidth, H = b.clientHeight, n = Math.max(S.players.length, 1);
    var name = 30, d = Math.min(Math.min(W, H) * 0.3, 190), rx, ry;
    // Shrink the tokens until no seat (token plus name plate) touches its
    // neighbour: side by side they need the plate's width, stacked they need
    // the token and the plate.
    for (var tries = 0; tries < 40; tries++) {
      ry = Math.max((H - d - name) / 2 - 12, 10);
      rx = Math.max(Math.min((W - d * 1.3) / 2 - 4, ry * 1.7), 10);
      var fits = true;
      for (var i = 0; i < n && fits && n > 1; i++) {
        var a1 = 2 * Math.PI * i / n, a2 = 2 * Math.PI * (i + 1) / n;
        var dx = Math.abs(rx * (Math.sin(a2) - Math.sin(a1))), dy = Math.abs(ry * (Math.cos(a2) - Math.cos(a1)));
        if (dx < d * 1.12 && dy < d + name) fits = false;
      }
      if (fits || d <= 40) break;
      d *= 0.95;
    }
    geo = { W: W, H: H, d: d, rx: rx, ry: ry, cx: W / 2, cy: (H - name) / 2 };
  }
  function seatXY(i) {
    var a = 2 * Math.PI * i / Math.max(S.players.length, 1);
    return { x: geo.cx + geo.rx * Math.sin(a), y: geo.cy - geo.ry * Math.cos(a) };
  }
  function drawBoard() {
    measure();
    var order = L.nightOrder(S.players, S.fabled);
    var grim = !S.isPublic;
    var nominee = S.nomination ? S.players[S.nomination[1]] : null;
    var html = '';
    S.players.forEach(function (p, i) {
      var at = seatXY(i), n = order.get(p);
      var cls = ['gm-seat'];
      if (p.isDead) cls.push('dead');
      if (S.marked === i) cls.push('marked');
      if (pending && pending.from === i) cls.push('from');
      if (S.nomination) {
        if (S.votes[i]) cls.push('hand');
        if (S.nomination[1] === i) cls.push('nominee');
        if (S.nomination[0] === i) cls.push('nominator');
        if (!L.canVote(p, nominee)) cls.push('cantvote');
      }
      html += '<div class="' + cls.join(' ') + '" style="left:' + at.x.toFixed(1) + 'px;top:' + at.y.toFixed(1) +
        'px;width:' + geo.d.toFixed(1) + 'px;--d:' + geo.d.toFixed(1) + 'px" data-i="' + i + '">' +
        '<button type="button" class="gm-token" data-act="token" data-i="' + i + '" aria-label="' + esc(p.name) + '">' +
        tokenHTML(p.role, !grim) +
        (p.isDead ? '<span class="gm-shroud"></span>' : '') +
        (p.isDead && !p.isVoteless ? '<span class="gm-ghost" title="Vote token"></span>' : '') +
        (S.marked === i ? '<span class="gm-block">' + ICON.skull + '</span>' : '') +
        (S.nomination && S.votes[i] ? '<span class="gm-hand">' + ICON.hand + '</span>' : '') +
        '</button>' +
        (grim && S.numbers && n.first ? '<span class="gm-n gm-n1" title="First night">' + n.first + '</span>' : '') +
        (grim && S.numbers && n.other ? '<span class="gm-n gm-n2" title="Other nights">' + n.other + '</span>' : '') +
        '<button type="button" class="gm-name" data-act="seat" data-i="' + i + '"><span class="gm-plate"><span data-user-content>' + esc(p.name) + '</span>' +
        (p.pronouns ? '<small data-user-content>' + esc(p.pronouns) + '</small>' : '') + '</span></button></div>';
      if (!grim) return;
      // Reminders run from the token towards the middle of the table.
      var dx = geo.cx - at.x, dy = geo.cy - at.y, len = Math.sqrt(dx * dx + dy * dy) || 1;
      var rs = Math.max(30, geo.d * 0.5);
      var room = Math.max(len - geo.d / 2 - rs * 0.6 - Math.max(dy / len, 0) * 34, rs);
      var step = Math.min(rs * 1.04, room / (p.reminders.length + 1));
      function spot(k) {
        // Heading down the table, a reminder starts below the name plate.
        var t = geo.d / 2 + rs * 0.5 + Math.max(dy / len, 0) * 34 + step * k;
        return 'left:' + (at.x + dx / len * t).toFixed(1) + 'px;top:' + (at.y + dy / len * t).toFixed(1) + 'px;width:' + rs.toFixed(1) + 'px';
      }
      p.reminders.forEach(function (rem, k) {
        html += '<button type="button" class="gm-rem" style="' + spot(k) + '" data-act="rem" data-i="' + i + '" data-k="' + k +
          '" title="Remove">' + reminderIcon(rem) + '<span data-user-content>' + esc(rem.name) + '</span></button>';
      });
      html += '<button type="button" class="gm-rem gm-rem-add" style="' + spot(p.reminders.length).replace(/width:[\d.]+px$/, 'width:' + (rs * 0.5).toFixed(1) + 'px') + '" data-act="addrem" data-i="' + i +
        '" aria-label="Add a reminder">' + ICON.plus + '</button>';
    });
    var t = L.teams(S.players);
    html += '<div class="gm-centre"><div class="gm-script" data-user-content>' + esc(script.name) + '</div>' +
      (script.author ? '<div class="gm-by" data-user-content>by ' + esc(script.author) + '</div>' : '') +
      (S.players.length ? '<div class="gm-counts"><span><b>' + S.players.length + '</b> players</span><span><b>' + t.alive +
        '</b> alive</span><span><b>' + t.votes + '</b> votes</span></div>' : '') +
      (t.enough ? '<div class="gm-comp"><b class="gm-c-townsfolk" title="Townsfolk">' + t.townsfolk + '</b><b class="gm-c-outsider" title="Outsiders">' + t.outsider +
        '</b><b class="gm-c-minion" title="Minions">' + t.minion + '</b><b class="gm-c-demon" title="Demons">' + t.demon + '</b>' +
        (t.traveller ? '<b class="gm-c-traveller" title="Travellers">' + t.traveller + '</b>' : '') + '</div>'
        : '<div class="gm-counts">' + (S.players.length ? 'Add more players' : 'Add players to begin') + '</div>') +
      (S.isNight ? '<div class="gm-phase">Night</div>' : '') + '</div>';
    $('gm-board').innerHTML = html;
    $('gm-app').classList.toggle('gm-night', S.isNight);
  }
  function drawBars() {
    var bar = $('gm-status'), html = '';
    if (pending) {
      var who = S.players[pending.from];
      html = '<span>' + (pending.kind === 'nominate' ? 'Who does ' + esc(who.name) + ' nominate?'
        : pending.kind === 'move' ? 'Move ' + esc(who.name) + ' to which seat?' : 'Swap ' + esc(who.name) + ' with whom?') + '</span>' +
        '<button type="button" class="gm-btn" data-act="cancel">Cancel</button>';
    } else if (S.nomination) {
      var a = S.players[S.nomination[0]], b = S.players[S.nomination[1]];
      var count = L.voters(S.players, S.votes, S.nomination[1]).length;
      html = '<span><b>' + esc(a.name) + '</b> nominated <b>' + esc(b.name) + '</b>. ' + count + (count === 1 ? ' vote' : ' votes') +
        ', majority ' + L.majority(S.players, b) + '. Tap players to raise hands.</span>' +
        '<button type="button" class="gm-btn" data-act="block">' + (S.marked === S.nomination[1] ? 'Off the block' : 'On the block') + '</button>' +
        '<button type="button" class="gm-btn gm-primary" data-act="finish">Finish vote</button>' +
        '<button type="button" class="gm-btn" data-act="novote">Cancel</button>';
    }
    bar.innerHTML = html;
    bar.hidden = !html;
    $('gm-view').textContent = S.isPublic ? 'Show Grimoire' : 'Show Town Square';
    $('gm-night').textContent = S.isNight ? 'Start day' : 'Start night';
    document.body.classList.toggle('gm-public', S.isPublic);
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
    return found.map(function (j) {
      return '<li><b>' + esc(j.a.name) + '</b> and <b>' + esc(j.b.name) + '</b>: <span data-user-content>' + esc(j.text) + '</span></li>';
    }).join('');
  }
  function drawPanels() {
    var html = '';
    if (!S.isPublic && S.players.length) {
      html += '<section class="gm-panel"><h2>Demon bluffs</h2><div class="gm-row">' + S.bluffs.map(function (r, i) {
        return '<button type="button" class="gm-token gm-small" data-act="bluff" data-i="' + i + '">' + tokenHTML(r) + '</button>';
      }).join('') + '</div></section>';
    }
    html += '<section class="gm-panel"><h2>Fabled</h2><div class="gm-row">' + S.fabled.map(function (r, i) {
      return '<button type="button" class="gm-token gm-small" data-act="unfable" data-i="' + i + '" title="Remove">' + tokenHTML(r) + '</button>';
    }).join('') + '<button type="button" class="gm-token gm-small gm-add" data-act="fable" aria-label="Add a Fabled">' + ICON.plus + '</button></div></section>';
    var found = S.isPublic ? [] : jinxes(inPlay());
    $('gm-panels').innerHTML = html;
    $('gm-jinxes').innerHTML = found.length ? '<section class="gm-panel"><h2>Jinxes in play</h2><ul class="gm-jinx">' + jinxHTML(found) + '</ul></section>' : '';
  }
  function draw() { drawBoard(); drawBars(); drawPanels(); }

  /* ── windows ── */
  function openModal(title, body, cls) {
    closeModal();
    var m = document.createElement('div');
    m.className = 'gm-modal';
    m.id = 'gm-modal';
    m.innerHTML = '<div class="gm-sheet ' + (cls || '') + '" role="dialog" aria-modal="true" aria-label="' + esc(title) + '">' +
      '<div class="gm-head"><h2>' + esc(title) + '</h2><button type="button" class="gm-x" data-act="close" aria-label="Close">' + ICON.close + '</button></div>' +
      '<div class="gm-body">' + body + '</div></div>';
    document.body.appendChild(m);
    var first = m.querySelector('input,textarea');
    if (first) { first.focus(); if (first.select) first.select(); }
    return m;
  }
  function closeModal() { var m = $('gm-modal'); if (m) m.remove(); modalDone = null; }
  var modalDone = null;
  // A question with a text box. Resolves with the text, or null if closed.
  function ask(title, value, placeholder) {
    return new Promise(function (resolve) {
      openModal(title, '<form class="gm-ask" data-form="ask"><input type="text" maxlength="60" value="' + esc(value || '') +
        '" placeholder="' + esc(placeholder || '') + '" autocomplete="off"><button type="submit" class="gm-btn gm-primary">OK</button></form>', 'gm-narrow');
      modalDone = resolve;
    });
  }
  function sure(title, yes) {
    return new Promise(function (resolve) {
      openModal(title, '<div class="gm-ask"><button type="button" class="gm-btn gm-primary" data-act="yes">' + esc(yes) +
        '</button><button type="button" class="gm-btn" data-act="close">Cancel</button></div>', 'gm-narrow');
      modalDone = resolve;
    });
  }
  function grid(roles, act, extra) {
    return '<div class="gm-grid">' + roles.map(function (r) {
      return '<button type="button" class="gm-pick" data-act="' + act + '" data-id="' + esc(r.id) + '" title="' + esc(r.ability) + '">' +
        '<span class="gm-token gm-small">' + tokenHTML(r) + '</span></button>';
    }).join('') + (extra || '') + '</div>';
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

  var target = -1;               // the seat (or -1 - bluff slot) a window is about
  function openRolePicker(index) {
    target = index;
    var roles = script.roles;
    // RoleModal.vue: a bluff is never a character a player already holds.
    if (index < 0) roles = roles.filter(function (r) { return !S.players.some(function (p) { return p.role === r; }); });
    var body = byTeam(roles, function (t, mine) { return '<h3 class="' + t[0] + '">' + t[1] + '</h3>' + grid(mine, 'setrole'); });
    if (index >= 0 && otherTravellers.length) body += '<h3 class="traveller">Other Travellers</h3>' + grid(otherTravellers, 'setrole');
    body += '<p class="gm-foot"><button type="button" class="gm-btn" data-act="setrole" data-id="">No character</button></p>';
    openModal(index < 0 ? 'Demon bluff' : 'Character for ' + S.players[index].name, body);
  }
  function openReminders(index) {
    target = index;
    var found = L.availableReminders(script.roles, S.players, S.bluffs, S.fabled, otherTravellers);
    openModal('Reminder for ' + S.players[index].name, '<div class="gm-grid">' + found.map(function (rem, k) {
      return '<button type="button" class="gm-rem gm-rem-pick" data-act="pickrem" data-k="' + k + '">' + reminderIcon(rem) +
        '<span>' + esc(rem.name) + '</span></button>';
    }).join('') + '</div>');
    openReminders.found = found;
  }
  function openSeat(index) {
    target = index;
    var p = S.players[index];
    function item(act, label) { return '<button type="button" class="gm-item" data-act="' + act + '">' + label + '</button>'; }
    openModal(p.name, '<div class="gm-menu">' +
      item('m-dead', p.isDead ? 'Bring back to life' : 'Mark as dead') +
      (p.isDead ? item('m-ghost', p.isVoteless ? 'Give back the vote token' : 'Vote token used') : '') +
      (p.role && !S.isPublic ? item('m-show', 'Show character') : '') +
      (!S.nomination ? item('m-nominate', 'Nominate') : '') +
      item('m-rename', 'Rename') + item('m-pronouns', 'Pronouns') +
      (S.players.length > 1 ? item('m-move', 'Move to a seat') + item('m-swap', 'Swap seats') : '') +
      item('m-remove', 'Remove') + '</div>', 'gm-narrow');
  }
  function showCharacter(role) {
    openModal(role.name, '<div class="gm-show"><span class="gm-token gm-big">' + tokenHTML(role) + '</span>' +
      '<p class="gm-ability" data-user-content>' + esc(role.ability) + '</p>' +
      (role.href ? '<p><a href="' + esc(role.href) + '" target="_blank" rel="noopener">Open its page</a></p>' : '') + '</div>', 'gm-narrow');
  }

  var selection = null, multiple = false;
  function openAssign() {
    var count = L.nonTravellers(S.players);
    if (count < 5) { openModal('Characters', '<p>Add at least 5 players first.</p>', 'gm-narrow'); return; }
    if (!selection) selection = L.selectRandomRoles(script.roles, count);
    var row = L.composition(count);
    var total = L.selectedCount(selection);
    var body = TEAMS.map(function (t) {
      var mine = selection[t[0]];
      if (!mine) return '';
      var picked = mine.reduce(function (a, e) { return a + e.selected; }, 0);
      return '<h3 class="' + t[0] + '">' + t[1] + ' <span class="gm-of">' + picked + (row[t[0]] != null ? ' / ' + row[t[0]] : '') + '</span></h3>' +
        '<div class="gm-grid">' + mine.map(function (e) {
          return '<button type="button" class="gm-pick' + (e.selected ? ' on' : '') + '" data-act="sel" data-id="' + esc(e.role.id) +
            '" title="' + esc(e.role.ability) + '"><span class="gm-token gm-small">' + tokenHTML(e.role) + '</span>' +
            (e.selected > 1 ? '<span class="gm-times">x' + e.selected + '</span>' : '') + '</button>';
        }).join('') + '</div>';
    }).join('');
    body += (L.hasSetupRoles(selection) ? '<p class="gm-warn">A selected character changes the setup. The counts above do not account for it.</p>' : '') +
      '<label class="gm-check"><input type="checkbox" data-act="multi"' + (multiple ? ' checked' : '') + '> Allow duplicate characters</label>' +
      '<p class="gm-foot"><button type="button" class="gm-btn" data-act="reshuffle">Shuffle characters</button>' +
      '<button type="button" class="gm-btn gm-primary" data-act="deal"' + (!total || total > count ? ' disabled' : '') + '>Assign ' + total + ' at random</button></p>';
    var m = $('gm-modal'), top = m ? m.querySelector('.gm-sheet').scrollTop : 0;
    openModal('Characters for ' + count + ' players', body);
    $('gm-modal').querySelector('.gm-sheet').scrollTop = top;
  }

  function sheetRow(r, key, grim) {
    var who = grim ? (r.players || []).map(function (p) {
      return '<span class="' + (p.isDead ? 'gm-gone' : '') + '" data-user-content>' + esc(p.name) + '</span>';
    }).join(', ') : '';
    return '<li class="gm-li-' + esc(r.team) + '">' + (r.icon ? iconImg(r, 'gm-sicon') : '<span class="gm-sicon"></span>') +
      '<div><b>' + esc(r.name) + '</b>' + (who ? ' <em>' + who + '</em>' : '') +
      (r[key] ? '<p data-user-content>' + marks(r[key]) + '</p>' : '') + '</div></li>';
  }
  function openNight() {
    var grim = !S.isPublic;
    var sheet = L.nightSheet(script.roles, S.players, S.fabled, info);
    openModal('Night order', '<div class="gm-cols"><div><h3>First night</h3><ol class="gm-sheetlist">' +
      sheet.first.map(function (r) { return sheetRow(r, 'firstNightReminder', grim); }).join('') + '</ol></div>' +
      '<div><h3>Other nights</h3><ol class="gm-sheetlist">' +
      sheet.other.map(function (r) { return sheetRow(r, 'otherNightReminder', grim); }).join('') + '</ol></div></div>', 'gm-widesheet');
  }
  function openReference() {
    var grim = !S.isPublic;
    var body = byTeam(script.roles, function (t, mine) {
      return '<h3 class="' + t[0] + '">' + t[1] + '</h3><ul class="gm-sheetlist">' + mine.map(function (r) {
        var who = grim ? S.players.filter(function (p) { return p.role === r; }).map(function (p) { return esc(p.name); }).join(', ') : '';
        return '<li class="gm-li-' + esc(r.team) + '">' + (r.icon ? iconImg(r, 'gm-sicon') : '<span class="gm-sicon"></span>') + '<div>' +
          (r.href ? '<a href="' + esc(r.href) + '" target="_blank" rel="noopener"><b>' + esc(r.name) + '</b></a>' : '<b>' + esc(r.name) + '</b>') +
          (who ? ' <em data-user-content>' + who + '</em>' : '') + '<p data-user-content>' + esc(r.ability) + '</p></div></li>';
      }).join('') + '</ul>';
    });
    var found = jinxes(script.roles);
    if (found.length) body += '<h3>Jinxes</h3><ul class="gm-jinx">' + jinxHTML(found) + '</ul>';
    openModal(script.name, body || '<p>This script has no characters.</p>', 'gm-widesheet');
  }
  function openHistory() {
    openModal('Vote log', S.history.length ? '<ol class="gm-log">' + S.history.map(function (h) {
      return '<li><b data-user-content>' + esc(h.nominator) + '</b> nominated <b data-user-content>' + esc(h.nominee) + '</b> (' + esc(h.type) + '): ' +
        h.votes.length + ' of ' + h.majority + ' needed' + (h.votes.length ? '. <span data-user-content>' + esc(h.votes.join(', ')) + '</span>' : '') + '</li>';
    }).join('') + '</ol><p class="gm-foot"><button type="button" class="gm-btn" data-act="clearlog">Clear</button></p>' : '<p>No votes yet.</p>', 'gm-narrow');
  }
  function openMore() {
    function item(act, label) { return '<button type="button" class="gm-item" data-act="' + act + '">' + label + '</button>'; }
    openModal('More', '<div class="gm-menu">' +
      item('x-log', 'Vote log') + item('x-copy', 'Copy the Town Square as text') + item('x-copygrim', 'Copy the Grimoire as text') +
      item('x-numbers', S.numbers ? 'Hide night numbers' : 'Show night numbers') +
      (S.players.length > 2 ? item('x-shuffle', 'Shuffle seats') : '') +
      item('x-clearroles', 'Clear characters') + (S.players.length ? item('x-clear', 'Remove all players') : '') + '</div>', 'gm-narrow');
  }

  var scripts = null;
  function openScripts() {
    var builder = 0;
    try { builder = (JSON.parse(localStorage.getItem('botc_script')) || []).length; } catch (e) {}
    openModal('Script', '<div class="gm-menu">' + EDITIONS.map(function (e) {
      return '<button type="button" class="gm-item" data-act="edition" data-id="' + e[0] + '">' + e[1] + '</button>';
    }).join('') + (builder ? '<button type="button" class="gm-item" data-act="builder">Your Script Builder roster (' + builder + ')</button>' : '') + '</div>' +
      '<h3>Wiki scripts</h3><input type="search" id="gm-find" class="gm-input" placeholder="Search scripts" autocomplete="off">' +
      '<div id="gm-found" class="gm-menu"></div>' +
      '<h3>Script JSON</h3><p class="gm-foot"><label class="gm-btn">Upload a file<input type="file" id="gm-file" accept=".json,application/json" hidden></label></p>' +
      '<p id="gm-script-msg" class="gm-warn" hidden></p>');
    function show() {
      var q = ($('gm-find').value || '').toLowerCase().trim();
      var rows = (scripts || []).filter(function (s) {
        return !q || (String(s.name) + ' ' + String(s.author || '')).toLowerCase().indexOf(q) >= 0;
      }).slice(0, 40);
      $('gm-found').innerHTML = scripts ? rows.map(function (s) {
        return '<button type="button" class="gm-item" data-act="wiki" data-id="' + esc(s.slug) + '"><span data-user-content>' + esc(s.name) +
          '</span>' + (s.author ? ' <small data-user-content>' + esc(s.author) + '</small>' : '') + '</button>';
      }).join('') || '<p>No script by that name.</p>' : '<p>Loading…</p>';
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
    if (!scripts) {
      json('scripts.json?fields=browse').then(function (rows) {
        scripts = rows.slice().sort(function (a, b) { return String(a.name).localeCompare(String(b.name)); });
        if ($('gm-find')) show();
      }).catch(function () { if ($('gm-found')) $('gm-found').innerHTML = '<p>The script list could not be loaded.</p>'; });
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
    var lines = [script.name + ' (' + (S.isNight ? 'Night' : 'Day') + ')'];
    S.players.forEach(function (p, i) {
      var bits = [p.isDead ? (p.isVoteless ? 'dead, no vote' : 'dead, has vote') : 'alive'];
      if (grim && p.role) bits.unshift(p.role.name);
      if (grim && p.reminders.length) bits.push(p.reminders.map(function (r) { return r.name; }).join(', '));
      lines.push((i + 1) + '. ' + p.name + (S.marked === i ? ' [on the block]' : '') + ' (' + bits.join('; ') + ')');
    });
    lines.push(t.alive + ' alive, ' + t.votes + ' votes, ' + Math.ceil(t.alive / 2) + ' to execute');
    if (grim && S.bluffs.some(Boolean)) lines.push('Bluffs: ' + S.bluffs.filter(Boolean).map(function (r) { return r.name; }).join(', '));
    return lines.join('\n');
  }
  function toast(text) {
    var t = $('gm-toast');
    t.textContent = text; t.hidden = false;
    clearTimeout(toast.timer);
    toast.timer = setTimeout(function () { t.hidden = true; }, 2200);
  }

  /* ── actions ── */
  function seatTapped(i) {
    if (pending) {
      var from = pending.from, kind = pending.kind;
      pending = null;
      if (from === i) return changed();
      if (kind === 'nominate') { S.nomination = [from, i]; S.votes = []; }
      if (kind === 'swap') {
        S.nomination = L.nominationAfterSwap(S.nomination, from, i);
        if (S.marked === from) S.marked = i; else if (S.marked === i) S.marked = from;
        var v = S.votes[from]; S.votes[from] = S.votes[i]; S.votes[i] = v;
        L.swap(S.players, from, i);
      }
      if (kind === 'move') {
        S.nomination = L.nominationAfterMove(S.nomination, from, i);
        S.marked = S.marked < 0 ? -1 : L.nominationAfterMove([S.marked], from, i)[0];
        while (S.votes.length < S.players.length) S.votes.push(false);
        L.move(S.votes, from, i);
        L.move(S.players, from, i);
      }
      return changed();
    }
    if (S.nomination) {
      if (!L.canVote(S.players[i], S.players[S.nomination[1]])) return toast('No vote token.');
      S.votes[i] = !S.votes[i];
      return changed();
    }
    return false;
  }
  var ACT = {
    close: function () { var done = modalDone; closeModal(); if (done) done(null); },
    yes: function () { var done = modalDone; closeModal(); if (done) done(true); },
    cancel: function () { pending = null; changed(); },
    token: function (el) {
      var i = +el.dataset.i;
      if (seatTapped(i) !== false) return;
      if (S.isPublic) { L.toggleStatus(S.players[i], true); if (S.players[i].isDead && S.marked === i) S.marked = -1; changed(); }
      else openRolePicker(i);
    },
    seat: function (el) { var i = +el.dataset.i; if (seatTapped(i) === false) openSeat(i); },
    rem: function (el) { S.players[+el.dataset.i].reminders.splice(+el.dataset.k, 1); changed(); },
    addrem: function (el) { openReminders(+el.dataset.i); },
    pickrem: function (el) {
      var rem = openReminders.found[+el.dataset.k], p = S.players[target];
      if (rem.role !== 'custom') { p.reminders.push({ role: rem.role, name: rem.name }); closeModal(); return changed(); }
      ask('Custom note', '').then(function (text) {
        if (text) { p.reminders.push({ role: 'custom', name: text }); changed(); }
      });
    },
    setrole: function (el) {
      var role = byId[el.dataset.id] || null;
      if (target < 0) S.bluffs[-target - 1] = role; else S.players[target].role = role;
      closeModal(); changed();
    },
    bluff: function (el) { openRolePicker(-1 - (+el.dataset.i)); },
    fable: function () {
      var free = script.fabled.filter(function (r) { return S.fabled.indexOf(r) < 0; });
      openModal('Fabled', byTeam(free, function (t, mine) { return '<h3 class="' + t[0] + '">' + t[1] + '</h3>' + grid(mine, 'addfable'); }) || '<p>None left.</p>');
    },
    addfable: function (el) { var r = byId[el.dataset.id]; if (r) S.fabled.push(r); closeModal(); changed(); },
    unfable: function (el) { S.fabled.splice(+el.dataset.i, 1); changed(); },
    add: function () {
      if (S.players.length >= L.MAX_PLAYERS) return toast(L.MAX_PLAYERS + ' players at most.');
      ask('Player name', '').then(function (name) {
        if (!name) return;
        S.players.push(L.newPlayer(name)); selection = null; changed();
        ACT.add();
      });
    },
    assign: function () { openAssign(); },
    sel: function (el) {
      Object.keys(selection).forEach(function (team) {
        selection[team].forEach(function (e) {
          if (e.role.id !== el.dataset.id) return;
          e.selected = multiple ? (e.selected >= 3 ? 0 : e.selected + 1) : (e.selected ? 0 : 1);
        });
      });
      openAssign();
    },
    multi: function (el) { multiple = el.checked; },
    reshuffle: function () { selection = null; openAssign(); },
    deal: function () { if (L.assignRoles(S.players, selection)) { closeModal(); changed(); } },
    night: function () { openNight(); },
    reference: function () { openReference(); },
    scripts: function () { openScripts(); },
    edition: function (el) { pickScript({ kind: 'edition', id: el.dataset.id }); },
    builder: function () { pickScript({ kind: 'builder' }); },
    wiki: function (el) { pickScript({ kind: 'wiki', slug: el.dataset.id }); },
    view: function () { S.isPublic = !S.isPublic; changed(); },
    phase: function () { S.isNight = !S.isNight; changed(); },
    more: function () { openMore(); },
    block: function () { S.marked = S.marked === S.nomination[1] ? -1 : S.nomination[1]; changed(); },
    finish: function () {
      S.history.push(L.historyEntry(S.players, S.nomination, S.votes));
      S.nomination = null; S.votes = []; changed();
    },
    novote: function () { S.nomination = null; S.votes = []; changed(); },
    clearlog: function () { S.history = []; closeModal(); changed(); },
    'm-dead': function () {
      var p = S.players[target];
      L.toggleStatus(p, false); if (p.isDead && S.marked === target) S.marked = -1;
      closeModal(); changed();
    },
    'm-ghost': function () { var p = S.players[target]; p.isVoteless = !p.isVoteless; closeModal(); changed(); },
    'm-show': function () { showCharacter(S.players[target].role); },
    'm-nominate': function () { closeModal(); pending = { kind: 'nominate', from: target }; changed(); },
    'm-move': function () { closeModal(); pending = { kind: 'move', from: target }; changed(); },
    'm-swap': function () { closeModal(); pending = { kind: 'swap', from: target }; changed(); },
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
      sure('Remove ' + p.name + '?', 'Remove').then(function (ok) {
        if (!ok) return;
        S.nomination = L.nominationAfterRemove(S.nomination, i);
        if (!S.nomination) S.votes = []; else S.votes.splice(i, 1);
        S.marked = S.marked === i ? -1 : S.marked > i ? S.marked - 1 : S.marked;
        S.players.splice(i, 1); selection = null; changed();
      });
    },
    'x-log': function () { openHistory(); },
    'x-copy': function () { copy(asText(false)); },
    'x-copygrim': function () { copy(asText(true)); },
    'x-numbers': function () { S.numbers = !S.numbers; closeModal(); changed(); },
    'x-shuffle': function () {
      sure('Shuffle the seats?', 'Shuffle').then(function (ok) {
        if (!ok) return;
        S.players = L.shuffled(S.players); S.nomination = null; S.votes = []; S.marked = -1; changed();
      });
    },
    'x-clearroles': function () {
      sure('Clear every character and reminder?', 'Clear').then(function (ok) {
        if (!ok) return;
        S.players = L.clearRoles(S.players); S.fabled = []; S.bluffs = [null, null, null]; changed();
      });
    },
    'x-clear': function () {
      sure('Remove all players?', 'Remove all').then(function (ok) {
        if (!ok) return;
        S.players = []; S.bluffs = [null, null, null]; S.fabled = []; S.nomination = null; S.votes = [];
        S.marked = -1; S.history = []; selection = null; changed();
      });
    }
  };
  function copy(text) {
    closeModal();
    var done = function () { toast('Copied.'); };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, function () { toast('Could not copy.'); });
    else toast('Could not copy.');
  }

  document.addEventListener('click', function (e) {
    var el = e.target.closest ? e.target.closest('[data-act]') : null;
    if (el) {
      if (el.tagName === 'INPUT' && el.type === 'checkbox') return;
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
    var done = modalDone, text = e.target.querySelector('input').value.trim();
    closeModal();
    if (done) done(text);
  });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && $('gm-modal')) ACT.close(); });
  // A small official icon that is missing falls back to its original once.
  document.addEventListener('error', function (e) {
    var img = e.target;
    if (!img || img.tagName !== 'IMG' || !img.closest || !img.closest('.gm-app, .gm-modal')) return;
    if (img.dataset.fb) { var fb = img.dataset.fb; img.removeAttribute('data-fb'); img.src = fb; }
    else img.style.visibility = 'hidden';
  }, true);
  var resizeTimer = 0;
  window.addEventListener('resize', function () { clearTimeout(resizeTimer); resizeTimer = setTimeout(drawBoard, 80); });

  /* ── start ── */
  function start() {
    var d = saved();
    var asked = new URLSearchParams(location.search);
    var want = asked.get('s') ? { kind: 'wiki', slug: asked.get('s') }
      : asked.get('from') === 'builder' ? { kind: 'builder' } : (d && d.script) || { kind: 'edition', id: 'tb' };
    loadOfficials().then(function () {
      return resolveScript(want).catch(function () { toast('That script could not be loaded.'); return editionScript('tb'); });
    }).then(function (next) {
      setScript(next);
      if (d) adopt(d);
      $('gm-loading').hidden = true;
      $('gm-app').hidden = false;
      changed();
      if (asked.get('s') || asked.get('from')) history.replaceState(history.state, '', location.pathname);
    }).catch(function () {
      $('gm-loading').textContent = 'The Grimoire could not load. Reload the page to try again.';
    });
  }
  start();
})();
