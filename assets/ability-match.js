/* "Similar Characters" on Grimoire Forge: which characters already do what
   this ability does. The page keeps the panel; the matching and the list are
   here.

   Search needs every word typed to be on the page, so it cannot answer this:
   the same idea is written as "dies", "is killed" and "choose a player to
   kill". Here an ability becomes a bag of word stems and neighbouring pairs,
   the game's common synonyms folded together, each weighted by how rare it is
   across the wiki, and two abilities are compared by the angle between the
   bags (0 = nothing shared, 1 = the same).

   It runs in the browser over the grid feed and the official roster, fetched
   once there is an ability to compare. The feed is published pages only, so a
   draft is never shown to anybody.

   The engine half (build, find) has no DOM and runs in Node for the tests. */
(function () {
  'use strict';

  // Words that say nothing about what an ability does.
  var STOP = words('a an the of to in on at is are be been and or if it its this that they them their you ' +
    'your he she his her with for as by from then than but so also may can will would has have had do does ' +
    'did was were player character who whom which when there someone somebody anyone everyone whether either just even ' +
    'immediately certain until till except s t');
  // One spelling per idea. The left side is a stem, as stem() leaves it.
  var SAME = pairs('pick:choose select:choose chosen:choose chose:choose point:choose kill:die dead:die death:die slay:die ' +
    'slain:die murder:die learnt:learn know:learn discover:learn told:learn woke:wake won:win lost:lose ' +
    'became:become turn:become drunken:drunk execution:execut executed:execut nominee:nominat nomination:nominat ' +
    'nominator:nominat traveler:traveller neighbour:neighbor neighbouring:neighbor ' +
    'resurrect:revive resurrection:revive alive:live living:live ' +
    'cant:cannot every:each another:other opposite:other team:alignment side:alignment gain:become protect:safe ' +
    'today:day tomorrow:day tonight:night publicly:public secretly:secret begin:start ' +
    'one:1 two:2 three:3 four:4 five:5 six:6 first:1st second:2nd third:3rd');
  // Tuned on official abilities reworded by hand, then checked on others
  // (migration/tests/ability-match.test.mjs has some of those): PAIR is what two words side by side count for beside one, and
  // the square root in rare() is what keeps one odd word from outweighing the
  // rest of the sentence.
  var PAIR = 0.6, CLOSE = 0.75, FLOOR = 0.3, LIMIT = 6;

  function words(s) { var o = Object.create(null); s.split(' ').forEach(function (w) { o[w] = true; }); return o; }
  function pairs(s) { var o = Object.create(null); s.split(' ').forEach(function (p) { p = p.split(':'); o[p[0]] = p[1]; }); return o; }

  function stem(w) {
    if (SAME[w]) return SAME[w];
    if (/^\d/.test(w)) return w;
    if (/ies$/.test(w) && w.length > 4) w = w.slice(0, -3) + 'y';
    else if (/[^s]s$/.test(w) && w.length > 3) w = w.slice(0, -1);
    if (SAME[w]) return SAME[w];
    if (/ied$/.test(w)) w = w.slice(0, -3) + 'y';
    else if (/ing$/.test(w) && w.length > 5) w = w.slice(0, -3);
    else if (/ed$/.test(w) && w.length > 4) w = w.slice(0, -2);
    if (/([^aeiousl])\1$/.test(w)) w = w.slice(0, -1);
    if (w === 'die' || w === 'dy') return 'die';
    w = SAME[w] || SAME[w + 'e'] || w;
    return w.length > 4 ? w.replace(/e$/, '') : w;
  }
  // The words of a text, unstemmed: what "the same ability" is judged on.
  function split(s) {
    return String(s == null ? '' : s).toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f\u200b-\u200d\ufeff]/g, '')
      .replace(/['\u2019]/g, '').replace(/&/g, ' and ').split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  }
  // A character's own name inside its ability ("a Minion becomes the Imp")
  // counts as the same word for everybody.
  function own(list, name) {
    var n = split(name).filter(function (w, i) { return i || w !== 'the'; });
    if (!n.length) return list;
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var hit = n.every(function (w, j) { return list[i + j] === w; });
      if (hit) { out.push('ownname'); i += n.length - 1; } else out.push(list[i]);
    }
    return out;
  }
  function read(ability, name) {
    var list = own(split(ability), name);
    var stems = list.filter(function (w) { return !STOP[w]; }).map(stem);
    var bag = new Map();
    stems.forEach(function (w, i) {
      bag.set(w, 1);
      if (i) bag.set(stems[i - 1] + ' ' + w, PAIR);
    });
    return { key: list.filter(function (w) { return w !== 'the'; }).join(' '), bag: bag };
  }

  /* rows: feed rows ({slug, name, ability, ...}); anything without an
     ability is left out. buildAsync() is the same work a few milliseconds at a
     time: the panel builds while somebody is typing. */
  function build(rows) {
    var s = steps(rows), r;
    do { r = s.next(); } while (!r.done);
    return r.value;
  }
  function buildAsync(rows) {
    var s = steps(rows);
    return new Promise(function (resolve, reject) {
      (function go() {
        try {
          var end = Date.now() + 8, r;
          do { r = s.next(); } while (!r.done && Date.now() < end);
          if (r.done) resolve(r.value); else setTimeout(go, 0);
        } catch (e) { reject(e); }
      })();
    });
  }
  function* steps(rows) {
    var df = new Map(), docs = [], i, d;
    rows = (rows || []).filter(function (r) { return r && r.ability; });
    for (i = 0; i < rows.length; i++) {
      d = read(rows[i].ability, rows[i].name);
      d.row = rows[i];
      d.bag.forEach(function (_, k) { df.set(k, (df.get(k) || 0) + 1); });
      docs.push(d);
      if (i % 25 === 24) yield;
    }
    function rare(k) { return Math.sqrt(Math.log(1 + docs.length / (1 + (df.get(k) || 0)))); }
    function weigh(d) {
      var sum = 0;
      d.bag.forEach(function (w, k) { w *= rare(k); d.bag.set(k, w); sum += w * w; });
      d.size = Math.sqrt(sum) || 1;
      return d;
    }
    for (i = 0; i < docs.length; i++) {
      weigh(docs[i]);
      if (i % 25 === 24) yield;
    }
    return {
      size: docs.length,
      /* The closest characters, best first: [{row, score, same}]. opts.name is
         the name being written. */
      find: function (ability, opts) {
        opts = opts || {};
        var q = read(ability, opts.name);
        // A word or pair no ability here uses can match nothing. Left in, it
        // is the rarest of all and drags every score down.
        q.bag.forEach(function (_, k) { if (!df.has(k)) q.bag.delete(k); });
        weigh(q);
        if (!q.bag.size) return [];
        var out = [];
        docs.forEach(function (d) {
          var dot = 0;
          q.bag.forEach(function (w, k) { var v = d.bag.get(k); if (v) dot += w * v; });
          var same = d.key === q.key, score = same ? 1 : dot / (q.size * d.size);
          if (score >= FLOOR) out.push({ row: d.row, score: score, same: same });
        });
        return out.sort(function (a, b) { return (b.same - a.same) || (b.score - a.score); }).slice(0, opts.limit || LIMIT);
      }
    };
  }

  /* ---- the panel ---- */

  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  var indexP = null;
  function load() {
    if (!indexP) {
      indexP = Promise.all([
        window.BotcData.json('characters.json?fields=grid'), window.BotcData.officials(),
        window.BotcData.script('char-filters.js')
      ]).then(function (r) {
        // officials() answers [] when it could not load. Usable, not kept.
        if (!r[1].length) indexP = null;
        // Officials first: on a tie, the one everybody knows leads.
        return buildAsync(r[1].concat(r[0]));
      }).catch(function (e) { indexP = null; throw e; });
    }
    return indexP;
  }

  /* opts: input (the ability box), out (the panel's box, holding what it says
     while there is no ability), name (the name box), team (its <select>, read
     for the labels). Returns {refresh}, called after every change to the
     ability. Nothing is fetched until there is an ability to compare. */
  function mount(opts) {
    var out = opts.out, timer = null, turn = 0, empty = out.innerHTML, drawn = empty;

    function team(v) {
      var o = Array.prototype.filter.call(opts.team.options, function (x) { return x.value === v; })[0];
      return o ? o.text : v;
    }
    // New tab: the ability being written stays where it is.
    function row(hit) {
      var c = hit.row, tag = hit.same ? 'Same ability' : hit.score >= CLOSE ? 'Very close' : '';
      return '<a class="am-row" href="' + esc(c.page || 'c/' + c.slug) + '" target="_blank" rel="noopener">' +
        '<img class="am-ico" src="' + esc(window.CharFilters.thumb(c)) + '" alt="" loading="lazy" decoding="async" ' +
          'onerror="this.onerror=null;this.src=\'assets/logo/favicon.png\'">' +
        '<span class="am-body"><span class="am-head"><b data-user-content>' + esc(c.name) + '</b>' +
          (tag ? '<span class="am-tag">' + tag + '</span>' : '') + '</span>' +
          '<span class="am-meta" data-user-content>' + esc(team(c.team)) +
            (c.official ? ' \u00b7 Official' : c.creator ? ' \u00b7 ' + esc(c.creator) : '') + '</span>' +
          '<span class="am-ability" data-user-content>' + esc(c.ability) + '</span></span></a>';
    }
    // Drawn only when it changed: a redraw while somebody types ends Chrome's
    // undo step (see "Never rewrite page markup on every keystroke").
    function draw(html) { if (html !== drawn) { drawn = html; out.innerHTML = html; } }
    function note(text) { draw('<p class="gf-hint" style="margin:0">' + text + '</p>'); }
    function show() {
      var mine = ++turn, text = opts.input.value;
      if (!text.trim()) return draw(empty);
      if (drawn === empty) note('Looking\u2026');
      load().then(function (index) {
        if (mine !== turn) return;
        var hits = index.find(text, { name: opts.name.value });
        if (hits.length) draw(hits.map(row).join('')); else note('Nothing similar found.');
      }).catch(function () {
        if (mine === turn) note('Could not load the characters.');
      });
    }
    function refresh() {
      clearTimeout(timer);
      timer = setTimeout(show, 300);
    }
    opts.name.addEventListener('input', refresh);
    return { refresh: refresh };
  }

  // read: the tag suggester (worker/autotag.js) finds its examples with it.
  var api = { build: build, buildAsync: buildAsync, mount: mount, read: read, CLOSE: CLOSE };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.AbilityMatch = api;
})();
