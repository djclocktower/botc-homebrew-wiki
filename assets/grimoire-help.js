/* Grimoire help: what the Storyteller could work out by hand, worked out
   for them. Nothing here changes a game: it only reads one and answers,
   and the Storyteller decides. The rules themselves are grimoire-logic.js
   (Town Square's, unchanged); this file is the wiki's own, on top.

   No DOM. Browser (window.GrimoireHelp) and Node (module.exports). */
(function (root) {
  'use strict';

  var TEAMS = ['townsfolk', 'outsider', 'minion', 'demon'];
  var TEAM_WORD = { townsfolk: 'townsfolk', outsider: 'outsider', outsiders: 'outsider', minion: 'minion', minions: 'minion', demon: 'demon', demons: 'demon' };

  // "[+2 Outsiders]" -> the text between the brackets, one per bracket.
  function brackets(ability) {
    var out = [], re = /\[([^\]]+)\]/g, m;
    while ((m = re.exec(String(ability || '')))) out.push(m[1].trim());
    return out;
  }

  /* What one bracket does to the counts: a list of choices, each a map of
     team -> change, or null when it is not about counts ("No evil
     characters", "1 Townsfolk is evil"). "+2 Outsiders" is one choice,
     "-1 or +1 Outsider" two, "+0 to +2 Outsiders" three. Any change to
     another team is taken from, or given to, the Townsfolk. */
  function readBracket(text) {
    var t = String(text).replace(/[\u2212\u2013]/g, '-').toLowerCase().trim();
    var m = /^([+-]?\d+)(?:\s*(or|to)\s*([+-]?\d+))?\s+(townsfolk|outsiders?|minions?|demons?)$/.exec(t);
    if (!m) return null;
    var team = TEAM_WORD[m[4]], a = parseInt(m[1], 10), b = m[3] == null ? null : parseInt(m[3], 10), ns = [a];
    if (b != null && m[2] === 'or') ns = [a, b];
    if (b != null && m[2] === 'to') { ns = []; for (var n = Math.min(a, b); n <= Math.max(a, b); n++) ns.push(n); }
    if (team === 'townsfolk') return null;      // nothing to take them from
    return ns.slice(0, 5).map(function (n) {
      var d = {}; d[team] = n; d.townsfolk = -n; return d;
    });
  }

  /* The setup for `base` (a row of counts) with these characters in the
     bag. Returns
       mods:     one per bracket of a setup character: {role, text, choices}
                 (choices null when the bracket is not about counts);
                 a setup character with no bracket gives one with text ''
       expected: the counts that satisfy every bracket, one per way of
                 reading them (so one entry normally, more for "or"/"to");
                 a combination that would need a negative count is left out
       unsure:   true when something is the Storyteller's to rule on */
  function setup(base, roles) {
    var mods = [], unsure = false;
    (roles || []).forEach(function (r) {
      if (!r || !r.setup) return;
      var bs = brackets(r.ability);
      if (!bs.length) { mods.push({ role: r, text: '', choices: null }); unsure = true; return; }
      bs.forEach(function (b) {
        var c = readBracket(b);
        if (!c) unsure = true;
        mods.push({ role: r, text: b, choices: c });
      });
    });
    var combos = [{}];
    mods.forEach(function (m) {
      if (!m.choices) return;
      var next = [];
      combos.forEach(function (acc) {
        m.choices.forEach(function (ch) {
          var sum = {};
          TEAMS.forEach(function (t) { sum[t] = (acc[t] || 0) + (ch[t] || 0); });
          next.push(sum);
        });
      });
      combos = next.slice(0, 12);
    });
    var seen = {}, expected = [];
    if (base) combos.forEach(function (c) {
      var row = {}, ok = true;
      TEAMS.forEach(function (t) { row[t] = (base[t] || 0) + (c[t] || 0); if (row[t] < 0) ok = false; });
      var key = TEAMS.map(function (t) { return row[t]; }).join('/');
      if (ok && !seen[key]) { seen[key] = 1; expected.push(row); }
    });
    if (expected.length > 1) unsure = true;
    return { mods: mods, expected: expected, unsure: unsure, changed: mods.some(function (m) { return m.choices; }) };
  }

  // Whether these picked counts are one of the expected rows.
  function fits(picked, expected) {
    return (expected || []).some(function (row) {
      return TEAMS.every(function (t) { return (picked[t] || 0) === row[t]; });
    });
  }

  /* ── what a character would learn ── */

  function isEvil(p) { return !!(p && p.role && (p.role.team === 'minion' || p.role.team === 'demon')); }
  function bare(p) { return p && p.role ? String(p.role.id || '').replace(/^off-/, '') : ''; }

  // The nearest living player each way round the circle (seat order).
  function livingNeighbours(players, i) {
    var n = players.length, out = [];
    [-1, 1].forEach(function (step) {
      for (var k = 1; k < n; k++) {
        var j = ((i + step * k) % n + n) % n;
        if (j !== i && !players[j].isDead) { if (out.indexOf(j) < 0) out.push(j); return; }
      }
    });
    return out;
  }

  // Pairs of evil players sitting side by side, the closing pair included.
  function evilPairs(players) {
    var n = players.length, pairs = 0;
    if (n < 2) return 0;
    for (var i = 0; i < (n === 2 ? 1 : n); i++) if (isEvil(players[i]) && isEvil(players[(i + 1) % n])) pairs++;
    return pairs;
  }

  // Characters that may register as another alignment, by official id.
  var MAY_SEEM = { recluse: 'evil', spy: 'good' };
  function mayDiffer(players, seats) {
    return seats.filter(function (j) { return MAY_SEEM[bare(players[j])]; }).map(function (j) {
      return { seat: j, as: MAY_SEEM[bare(players[j])] };
    });
  }

  // A reminder that says this player's ability may not be working.
  function impaired(p) {
    var hit = (p.reminders || []).filter(function (r) { return /poison|drunk/i.test(r.name || ''); })[0];
    if (hit) return hit.name;
    return bare(p) === 'drunk' ? 'Drunk' : '';
  }

  /* What seat i's character would learn tonight if it is working, for the
     few characters this knows (official ids). Returns null for the rest:
       {kind, seats, value, differs: [{seat, as}], impaired: 'Poisoned' | ''}
     `value` is the true count; `differs` names seats that may register
     otherwise, and `impaired` a reason the answer may be false. Whether to
     give it, or something else, is the Storyteller's call. */
  function hint(players, i, ctx) {
    var p = players[i];
    if (!p || !p.role) return null;
    var id = bare(p), seats, out = null;
    if (id === 'empath' && !p.isDead) {
      seats = livingNeighbours(players, i);
      out = { kind: 'empath', seats: seats, value: seats.filter(function (j) { return isEvil(players[j]); }).length,
        differs: mayDiffer(players, seats) };
    } else if (id === 'chef') {
      seats = [];
      players.forEach(function (q, j) { if (MAY_SEEM[bare(q)]) seats.push(j); });
      out = { kind: 'chef', seats: [], value: evilPairs(players), differs: mayDiffer(players, seats) };
    } else if (id === 'fortuneteller' && !p.isDead) {
      // Who reads as the Demon: the Demon, and whoever holds the red herring.
      var herring = [];
      seats = [];
      players.forEach(function (q, j) {
        var red = (q.reminders || []).some(function (r) { return /red herring/i.test(r.name || ''); });
        if (red) herring.push(j);
        if (red || (q.role && q.role.team === 'demon')) seats.push(j);
      });
      var maybe = [];
      players.forEach(function (q, j) { if (bare(q) === 'recluse') maybe.push(j); });
      out = { kind: 'fortuneteller', seats: seats, herring: herring, differs: mayDiffer(players, maybe) };
    } else if (id === 'undertaker' && !p.isDead && ctx && ctx.asked) {
      // What the Grimoire recorded: the player who died while on the block.
      out = { kind: 'undertaker', seats: [], executed: ctx.executed || null, differs: [] };
    }
    if (out) out.impaired = impaired(p);
    return out;
  }

  var api = { brackets: brackets, readBracket: readBracket, setup: setup, fits: fits,
    livingNeighbours: livingNeighbours, evilPairs: evilPairs, hint: hint };
  /* Bluffs to offer the Demon: good characters of the script that nobody
     holds and that are not bluffs already, Townsfolk before Outsiders in
     no more than one slot. Returns the three slots filled where empty. */
  function bluffs(roles, players, slots, rnd) {
    rnd = rnd || Math.random;
    var taken = {};
    players.forEach(function (p) { if (p.role) taken[p.role.id] = true; });
    slots.forEach(function (r) { if (r) taken[r.id] = true; });
    function pool(team) {
      var out = roles.filter(function (r) { return r.team === team && !taken[r.id]; });
      for (var i = out.length - 1; i > 0; i--) { var j = Math.floor(rnd() * (i + 1)), t = out[i]; out[i] = out[j]; out[j] = t; }
      return out;
    }
    var town = pool('townsfolk'), outs = pool('outsider');
    var hasOut = slots.some(function (r) { return r && r.team === 'outsider'; });
    return slots.map(function (r) {
      if (r) return r;
      if (!hasOut && outs.length && (rnd() < 0.34 || !town.length)) { hasOut = true; return outs.pop(); }
      return town.pop() || outs.pop() || null;
    });
  }
  api.bluffs = bluffs;
  /* Who a character picks when it acts, and the reminder they get: the
     owner's own setting on a wiki character (grimPick), or this short list
     for official ones, offered only while the character has that reminder. */
  var PICKS = { poisoner: [1, 'Poisoned', 'dusk'], monk: [1, 'Safe', 'dawn'], butler: [1, 'Master', 'dusk'], innkeeper: [2, 'Safe', 'dawn'],
    sailor: [1, 'Drunk', 'dusk'], courtier: [1, 'Drunk 3'], devilsadvocate: [1, 'Survives execution', 'dusk'], witch: [1, 'Cursed', 'dusk'],
    exorcist: [1, 'Chosen', 'dawn'], snakecharmer: [1, 'Poisoned'], widow: [1, 'Poisoned'], pukka: [1, 'Poisoned'], lleech: [1, 'Poisoned'] };
  // Every step a character offers: [{n, reminder, until, prompt}], [] for none.
  function picks(role) {
    if (!role) return [];
    var g = role.grimPick, own = (Array.isArray(g) ? g : g ? [g] : []).map(function (p) {
      var n = p && Math.round(Number(p.n));
      if (!(n >= 1 && n <= 3) || !p.reminder) return null;
      return { n: n, reminder: String(p.reminder).slice(0, 40), until: p.until === 'dusk' || p.until === 'dawn' ? p.until : '',
        prompt: String(p.prompt || '').slice(0, 120) };
    }).filter(Boolean).slice(0, 3);
    if (own.length) return own;
    var p = /^off-/.test(String(role.id || '')) ? PICKS[String(role.id).replace(/^off-/, '')] : null;
    if (!p) return [];
    var has = (role.reminders || []).filter(function (r) { return String(r).toLowerCase() === p[1].toLowerCase(); })[0];
    return has ? [{ n: p[0], reminder: has, until: p[2] || '', prompt: '' }] : [];
  }
  function pick(role) { return picks(role)[0] || null; }
  /* Reminders whose time is up as a phase begins. `boundary` is 'dusk' (a
     night begins) or 'dawn' (a day begins), `now` counts phases. One placed
     in this same phase is not up yet. Returns [{seat, k}]. */
  function ending(players, boundary, now) {
    var out = [];
    players.forEach(function (p, i) {
      (p.reminders || []).forEach(function (r) { if (r.until === boundary && r.at < now) out.push({ seat: i, k: r.k }); });
    });
    return out;
  }
  api.pick = pick; api.picks = picks; api.ending = ending;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.GrimoireHelp = api;
})(typeof window !== 'undefined' ? window : this);
