/* Script tags: the one list, and everything that reads it.

   A script's `tags` is an array of names from this list and nothing else:
   the save drops the rest (sanitizeScriptTags, asked by the Worker and the
   editor), so the filter on /scripts can never fill up with near copies.
   Adding a tag means editing GROUPS below and no other file. Renaming one
   means an entry in RENAMED, or pages that carry the old name lose it on
   their next save.

   Browser and Worker: no DOM. */
(function () {
  var TAGS_MAX = 8;

  var GROUPS = [
    ['Players', [
      ['Beginner Friendly', 'Good for players who are new to the game.'],
      ['Experienced Players', 'Best with a group that knows the game well.'],
      ['Online Friendly', 'Works well over voice chat or text.']
    ]],
    ['Feel', [
      ['Chaotic', 'Expect the unexpected.'],
      ['Puzzle', 'Solved by working through the information.'],
      ['Social', 'Won by talking, bluffing and reading people.'],
      ['Silly', 'Not to be taken too seriously.'],
      ['Fast', 'Games tend to end early.']
    ]],
    ['Built around', [
      ['Misinformation', 'A lot of what good learns is false.'],
      ['High Information', 'Good learns a lot.'],
      ['Poison & Drunkenness', 'Abilities often stop working.'],
      ['Madness', 'Players are made to act mad about something.'],
      ['Extra Deaths', 'More than one death a night is common.'],
      ['Resurrection', 'Dead players come back.'],
      ['Character Changes', 'Players become other characters.'],
      ['Alignment Changes', 'Players change sides.'],
      ['Outsider Count', 'The number of Outsiders is part of the puzzle.'],
      ['Executions', 'Executions do more than kill.'],
      ['Voting', 'Votes and nominations matter more than usual.'],
      ['Protection', 'Players are often kept alive.'],
      ['Extra Evil', 'More evil players than usual.'],
      ['Special Wins', 'There are other ways to win or lose.']
    ]],
    ['Theme', [
      ['Story', 'Has a setting or story of its own.'],
      ['Fandom', 'Based on a game, show, film or book.'],
      ['Horror', 'Dark or frightening.'],
      ['Fantasy', 'Magic, monsters and myths.'],
      ['Sci-Fi', 'Space, machines and the future.'],
      ['History & Folklore', 'Drawn from real history or old tales.'],
      ['Holiday', 'Made for a time of year.']
    ]],
    ['Status', [
      ['Playtested', 'Has been played and adjusted.'],
      ['Work in Progress', 'Still changing.']
    ]]
  ];
  var RENAMED = {};

  var INFO = Object.create(null), LIST = [];
  GROUPS.forEach(function (g) {
    g[1].forEach(function (t) {
      INFO[t[0].toLowerCase()] = { name: t[0], desc: t[1], group: g[0] };
      LIST.push(t[0]);
    });
  });

  function find(name) {
    var k = String(name == null ? '' : name).trim().toLowerCase();
    return INFO[k] || INFO[String(RENAMED[k] || '').toLowerCase()] || null;
  }
  function describe(name) { var t = find(name); return t ? t.desc : ''; }

  /* What a save keeps: names on the list, in the list's order, once each. */
  function sanitizeScriptTags(v) {
    var want = Object.create(null);
    (Array.isArray(v) ? v : typeof v === 'string' ? v.split(',') : []).slice(0, 60).forEach(function (n) {
      var t = typeof n === 'string' && find(n);
      if (t) want[t.name] = 1;
    });
    return LIST.filter(function (n) { return want[n]; }).slice(0, TAGS_MAX);
  }

  /* What a roster's own character tags say about the script. A tag is
     offered once enough of the characters carry one of its character tags;
     the owner decides. [script tag, character tags, how many characters] */
  var FROM_CHARACTERS = [
    ['Misinformation', ['false info', 'misregistration', 'think'], 4],
    ['High Information', ['information', 'you start knowing', 'true info'], 10],
    ['Poison & Drunkenness', ['poison', 'drunkenness'], 5],
    ['Madness', ['madness'], 3],
    ['Extra Deaths', ['multi-kill', 'day deaths'], 4],
    ['Resurrection', ['resurrection'], 2],
    ['Character Changes', ['character change'], 5],
    ['Alignment Changes', ['alignment change'], 4],
    ['Outsider Count', ['outsider modification'], 4],
    ['Executions', ['execution', 'execution survival', 'execution failure'], 7],
    ['Voting', ['votes', 'nominations'], 6],
    ['Protection', ['protection', 'safe', 'execution survival'], 5],
    ['Extra Evil', ['extra evil'], 3],
    ['Special Wins', ['win/loss condition'], 5]
  ];
  function suggest(entries) {
    var sets = (entries || []).map(function (c) {
      return String((c && c.tags) || '').toLowerCase().split(',').map(function (t) { return t.trim(); });
    });
    return FROM_CHARACTERS.filter(function (r) {
      return sets.filter(function (s) {
        return r[1].some(function (t) { return s.indexOf(t) >= 0; });
      }).length >= r[2];
    }).map(function (r) { return r[0]; });
  }

  /* The picker in publish-script.html: every tag as a button, the ones the
     roster points at outlined. opts: entries() -> the roster's characters,
     onChange(). A ninth tag cannot be picked. */
  function mountPicker(host, opts) {
    var picked = [];
    host.className = 'st-picker';
    host.innerHTML = GROUPS.map(function (g) {
      return '<div class="st-group"><span>' + g[0].replace('&', '&amp;') + '</span>' + g[1].map(function (t) {
        var n = t[0].replace('&', '&amp;');
        return '<button type="button" class="tag-pick-btn" data-st="' + n + '" title="' + t[1] + '">' + n + '</button>';
      }).join('') + '</div>';
    }).join('');
    var buttons = Array.prototype.slice.call(host.querySelectorAll('[data-st]'));
    function paint() {
      var hint = suggest(opts.entries());
      buttons.forEach(function (b) {
        var n = b.getAttribute('data-st'), on = picked.indexOf(n) >= 0;
        b.classList.toggle('selected', on);
        b.setAttribute('aria-pressed', String(on));
        b.classList.toggle('suggested', !on && hint.indexOf(n) >= 0);
        b.disabled = !on && picked.length >= TAGS_MAX;
      });
    }
    host.addEventListener('click', function (e) {
      var b = e.target.closest('[data-st]');
      if (!b) return;
      var n = b.getAttribute('data-st'), i = picked.indexOf(n);
      if (i >= 0) picked.splice(i, 1); else if (picked.length < TAGS_MAX) picked.push(n);
      paint();
      opts.onChange();
    });
    paint();
    return {
      get: function () { return sanitizeScriptTags(picked); },
      set: function (v) { picked = sanitizeScriptTags(v); paint(); },
      paint: paint
    };
  }

  var api = {
    mountPicker: mountPicker, GROUPS: GROUPS, LIST: LIST, TAGS_MAX: TAGS_MAX,
    describe: describe, sanitizeScriptTags: sanitizeScriptTags, suggest: suggest
  };
  if (typeof window !== 'undefined') window.ScriptTags = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
