/* Online rooms for the Grimoire (/grimoire): the lobby, the bar under the
   table, seats, votes, characters and notes between browsers. The server half
   is rooms/ (a Worker of its own); voice is grimoire-voice.js, fetched on the
   first press. migration/grimoire-online-guide.md has the whole picture.

   THE STORYTELLER'S BROWSER HOLDS THE GAME. It sends out only what this file
   picks for it: publicState() is everything a player's screen may show, and a
   character goes only to the seat that holds it. A new secret in the Grimoire
   stays secret unless it is added there. Deaths marked at night are held back
   until dawn.

   grimoire.js calls GrimoireLive(API) once, before it loads anything, and
   keeps what comes back as LIVE. */
(function () {
  'use strict';
  window.GrimoireLive = function (G) {
    var API = '/api/play/', S = G.S, L = G.L, esc = G.esc, btn = G.btn, it = G.menuItem, line = G.line;
    var asked = new URLSearchParams(location.search), wanted = String(asked.get('room') || '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 6);
    var STORE = 'botc_rooms';
    var I = {
      online: line('<circle cx="10" cy="10" r="7.5"/><path d="M2.5 10h15M10 2.5c5 5 5 10 0 15M10 2.5c-5 5-5 10 0 15"/>'),
      people: line('<circle cx="7.5" cy="7" r="3"/><path d="M2 16.5c0-3.5 2.5-5 5.5-5s5.5 1.5 5.5 5M13 4.3a3 3 0 0 1 0 5.4M15 12c2 .7 3 2.2 3 4.5"/>'),
      mic: line('<rect x="7.5" y="2.5" width="5" height="9" rx="2.5"/><path d="M4.5 9.5c0 3.4 2.3 5.3 5.5 5.3s5.5-1.9 5.5-5.3M10 14.8v2.7"/>'),
      micoff: line('<path d="M12.5 7.5V5a2.5 2.5 0 0 0-5 0v4c0 1.4 1 2.4 2.3 2.5M4.5 9.5c0 3.4 2.3 5.3 5.5 5.3 1.2 0 2.3-.3 3.2-.8M15.2 11.500c.2-.6.3-1.3.3-2M10 14.800v2.700M3 3l14 14"/>'),
      ear: line('<path d="M3 8v4h3l4.5 3.500v-11L6 8zM13.5 7.500c1.3 1.5 1.3 3.5 0 5M15.8 5.200c2.6 2.8 2.6 6.8 0 9.6"/>'),
      note: line('<path d="M3 4h14v9H9l-4 3.5V13H3z"/>'),
      hand: G.ICON.hand, lock: line('<rect x="4.5" y="9" width="11" height="8"/><path d="M7 9V6.500a3 3 0 0 1 6 0V9"/>'),
      quiet: line('<path d="M14.5 13.500A7 7 0 0 1 7 3a7.5 7.5 0 1 0 9.6 9.3 7 7 0 0 1-2.1 1.200z"/>'), phone: line('<path d="M5 3l2.5 4L6 8.800c1 2.2 3 4.2 5.2 5.200L13 12.500l4 2.500c-.5 2-2 2.5-3.5 2C8.5 15.5 4.5 11.5 3 6.5 2.5 5 3 3.5 5 3z"/>')
    };

    /* Keys to rooms, in this browser: {CODE: {token, at}} for a player and
       {CODE:host} for its Storyteller, so one browser can be both. */
    function keys() { try { var v = JSON.parse(localStorage.getItem(STORE)); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; } catch (e) { return {}; } }
    function setKey(name, val) {
      var all = keys(), old = Date.now() - 2 * 86400000;
      Object.keys(all).forEach(function (k) { if (!all[k] || !(all[k].at > old)) delete all[k]; });
      if (val) all[name] = Object.assign({ at: Date.now() }, val); else delete all[name];
      try { localStorage.setItem(STORE, JSON.stringify(all)); } catch (e) {}
    }
    function hostKey() {
      var all = keys();
      return Object.keys(all).filter(function (k) { return /:host$/.test(k) && all[k] && all[k].token; }).map(function (k) { return { code: k.slice(0, 6), token: all[k].token }; })[0] || null;
    }
    function call(path, body) {
      return fetch(API + path, body === undefined ? { credentials: 'same-origin' } : { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
        .then(function (r) { return r.json().catch(function () { return {}; }).then(function (d) { if (!r.ok) { var e = new Error(d.error || 'Online play cannot be reached.'); e.status = r.status; throw e; } return d; }); });
    }
    function link(code) { return location.origin + '/grimoire?room=' + code; }

    /* ── the connection ── */
    var status = null;             // /api/play/status, once asked for
    var room = null;               // {code, token, host} while in one
    var ws = null, tries = 0, retry = 0, heard = 0, beat = 0;
    var view = null;               // the last 'people' message: room, me, people
    var skew = 0;                  // the server's clock less this one
    var cards = {};                // host: {seat: role id}, as sent
    var card = null, cardShown = false;   // player: {role}
    var notes = {}, unread = {};   // {person: [notes]}; a player's own thread is under their id
    var asks = [];                 // requests waiting for an answer
    var lastPub = '', lastLog = '', lastScript = '', scriptOf = null, pubTimer = 0;
    var dusk = null, held = false; // deaths at night, kept back
    var night = null;              // the phase the quiet was last set for
    var chain = Promise.resolve(); // what arrives is put on the table in order
    var voice = null, loud = {};   // grimoire-voice.js, and who is speaking
    var LIVE = { guest: !!wanted };

    function up() { return !!(ws && ws.readyState === 1 && view); }
    function send(m) { if (ws && ws.readyState === 1) { ws.send(JSON.stringify(m)); return true; } G.toast('Not connected. Trying again.'); return false; }
    function join(code, token, host) {
      room = { code: code, token: token || '', host: !!host, name: room && room.code === code ? room.name : myName() };
      connect();
    }
    function connect() {
      clearTimeout(retry);
      if (!room) return;
      if (ws) { var old = ws; ws = null; old.onclose = old.onmessage = null; try { old.close(); } catch (e) {} }
      var w = ws = new WebSocket(location.origin.replace(/^http/, 'ws') + API + 'room/' + room.code + '/ws');
      heard = Date.now();
      w.onopen = function () { w.send(JSON.stringify({ t: 'hello', token: room.token, name: room.name })); };
      w.onmessage = function (e) {
        heard = Date.now();
        if (e.data === 'pong') return;
        var m; try { m = JSON.parse(e.data); } catch (x) { return; }
        if (Object.prototype.hasOwnProperty.call(GOT, m.t)) GOT[m.t](m);
      };
      w.onclose = function (e) {
        if (ws !== w) return;
        ws = null;
        if (e.code === 4002) return over('This room was opened in another tab or on another device.', true);
        if (e.code >= 4000 && e.code <= 4004) { if (room) over(''); return; }
        view = null; bar();
        again();
      };
      bar();
    }
    // The line dropped: try again, a little later each time; and find out if the room is still there.
    function again() {
      if (!room) return;
      var code = room.code;
      clearTimeout(retry);
      retry = setTimeout(function () {
        if (!room || room.code !== code) return;
        if (tries < 2) return connect();
        call('room/' + code).then(connect, function (e) { if (e.status === 404 || e.status === 403) over(e.message); else again(); });
      }, Math.min(15000, 700 * Math.pow(2, tries++)) + Math.random() * 500);
    }
    setInterval(function () {
      if (!ws || ws.readyState !== 1) return;
      if (Date.now() - heard > 45000) { ws.onclose({ code: 1006 }); return; }
      if (Date.now() - beat > 20000) { beat = Date.now(); ws.send('ping'); }
    }, 5000);
    // Back from a locked phone or a lost signal: at once, not at the next try.
    function wake() { if (room && !document.hidden && (!ws || ws.readyState > 1 || Date.now() - heard > 30000)) { tries = 0; connect(); } }
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('online', wake);

    // Out of the room, for whatever reason. A player's page starts afresh; a Storyteller keeps the game.
    function over(why, keep) {
      var was = room;
      clearTimeout(retry);
      if (!was) return;
      if (!keep) setKey(was.code + (was.host ? ':host' : ''), null);
      if (voice) { voice.stop(); voice = null; }
      if (ws) { ws.onclose = null; try { ws.close(); } catch (e) {} ws = null; }
      room = null; view = null; cards = {}; notes = {}; unread = {}; asks = []; loud = {}; lastPub = lastLog = lastScript = ''; dusk = null; held = false; tries = 0;
      if (status) status.mine = null;
      bar(); G.draw();
      if (!was.host) {
        G.openModal('Online game', '<p>' + esc(why || 'You left the room.') + '</p><p class="gm-foot">' + (keep ? btn('l-back', 'Use it here', 'gm-gold') : '') + btn('l-home', 'Open my own Grimoire', keep ? '' : 'gm-gold') + '</p>', 'gm-narrow');
      } else if (keep) {
        G.openModal('Online game', '<p>' + esc(why) + '</p><p class="gm-foot">' + btn('l-back', 'Use it here', 'gm-gold') + '</p>', 'gm-narrow');
      } else if (why) G.toast(why);
      over.code = was.code; over.token = was.token; over.host = was.host;
    }

    /* ── what arrives ── */
    function person(id) { return view ? view.people.filter(function (p) { return p.id === id; })[0] || null : null; }
    function inSeat(k) { return view && k ? view.people.filter(function (p) { return p.seat === k; })[0] || null : null; }
    function seatIndex(k) { for (var i = 0; i < S.players.length; i++) if (S.players[i].k === k) return i; return -1; }
    function nameOf(p) { return '<b data-user-content>' + esc(p ? p.name : 'Somebody') + '</b>'; }
    function meHost() { return !!(room && room.host); }
    var GOT = {
      welcome: function (m) {
        tries = 0;
        if (m.token) room.token = m.token;
        room.host = !!m.host;
        setKey(room.code + (room.host ? ':host' : ''), { token: room.token });
        skew = m.now - Date.now();
        if (room.host) {
          cards = {};
          Object.keys(m.cards || {}).forEach(function (k) { cards[k] = m.cards[k].role; });
          notes = m.notes || {};
          var pub = {}; try { pub = JSON.parse(m.pub || '{}'); } catch (e) {}
          // Back in the middle of a night: what the players still think is so.
          if (S.isNight && pub.night && pub.day === S.day && Array.isArray(pub.players)) {
            dusk = {}; pub.players.forEach(function (p) { dusk[p.k] = { d: !!p.isDead, v: !!p.isVoteless }; });
          }
          night = pub.players ? !!pub.night : null;
          lastPub = m.pub; lastLog = m.log; lastScript = m.script; scriptOf = null;
          setTimeout(function () { publish(); }, 0);
        } else {
          notes = {}; notes[m.id] = m.notes || [];
          card = m.card; cardShown = false;
          if (asked.get('room') !== room.code) history.replaceState(history.state, '', '?room=' + room.code);
          if (m.script) GOT.script({ data: m.script });
          if (m.log) GOT.log({ data: m.log });
          if (m.pub) GOT.state({ pub: m.pub });
          if (document.querySelector('#gm-modal [data-live="join"]')) G.closeModal(true);
        }
      },
      refused: function (m) {
        var code = room.code, login = /^Log in/.test(m.why);
        setKey(code, null);
        if (voice) { voice.stop(); voice = null; }
        room = null; view = null; bar();
        joinWindow(code, m.why, login);
      },
      closed: function (m) { over(m.why); },
      people: function (m) {
        view = m;
        if (voice) voice.sync(m.me.ears, mine());
        asks = asks.filter(function (a) { return person(a.from) && !(a.kind === 'sit' && inSeat(a.k)); });
        bar(); G.drawBoard(); refresh();
      },
      state: function (m) {
        chain = chain.then(ready).then(function () {
          var d = JSON.parse(m.pub), t = d.timer;
          d.isNight = d.night; d.log = seen.log; d.history = seen.history;
          var timer = t && t.total > 0 ? { total: +t.total, end: t.end ? t.end - skew : 0, left: t.end ? Math.max(0, t.end - skew - Date.now()) : +t.left || 0 } : null;
          G.show(d, timer);
          bar();
        }).catch(function (e) { console.error(e); });
      },
      log: function (m) { try { var d = JSON.parse(m.data); seen.log = Array.isArray(d.log) ? d.log : []; seen.history = Array.isArray(d.history) ? d.history : []; } catch (e) {} },
      script: function (m) {
        chain = chain.then(ready).then(function () { G.useSent(JSON.parse(m.data)); }).catch(function (e) { console.error(e); G.toast('The script could not be shown.'); });
      },
      card: function (m) {
        var had = card && card.role;
        card = m.card; cardShown = false; bar(); refresh();
        if (card && card.role !== had) { G.toast('The Storyteller sent your character.'); buzz(); }
      },
      note: function (m) {
        (notes[m.of] = notes[m.of] || []).push(m.e);
        var open = document.querySelector('#gm-modal [data-thread="' + CSS.escape(m.of) + '"]');
        if (open) thread(m.of);
        else if (m.e.st !== meHost()) { unread[m.of] = (unread[m.of] || 0) + 1; G.toast(meHost() ? 'A note from ' + (person(m.of) || { name: 'a player' }).name + '.' : 'A note from the Storyteller.'); buzz(); }
        bar();
      },
      ask: function (m) {
        asks = asks.filter(function (a) { return !(a.kind === m.kind && a.from === m.from); }).concat(m).slice(-6);
        bar(); buzz();
      },
      vote: function (m) { vote(m); },
      say: function (m) { G.toast(m.text); },
      reveal: function (m) {
        var d = m.data || {}, side = d.side === 'Good' || d.side === 'Evil' ? d.side : '';
        chain = chain.then(function () {
          G.openModal('The game is over', G.revealHTML(side, (Array.isArray(d.seats) ? d.seats : []).filter(Boolean).map(function (p) {
            return { name: String(p.name || ''), isDead: !!p.dead, role: G.role(p.role) };
          }), (Array.isArray(d.bluffs) ? d.bluffs : []).map(G.role)));
        });
      },
      v: function (m) { if (voice) voice.got(m); },
      'v-fresh': function () { if (voice) voice.fresh(); }
    };
    GOT['voice-off'] = function (m) { if (voice) { voice.stop(); voice = null; } G.toast(m.why); bar(); };
    var seen = { log: [], history: [] };
    var readyNow, isReady = new Promise(function (ok) { readyNow = ok; });
    function ready() { return isReady; }
    function buzz() { if (navigator.vibrate) try { navigator.vibrate(30); } catch (e) {} }
    function myName() { try { return localStorage.getItem('botc_room_name') || ''; } catch (e) { return ''; } }

    /* ── the Storyteller's side: what goes out ── */
    var nom = null, nomNo = 0;
    function nomId() {
      if (!S.nomination) { nom = null; return ''; }
      if (S.nomination !== nom) { nom = S.nomination; nomNo++; }
      return nomNo + '.' + start.toString(36);
    }
    var start = Date.now();
    /* Everything a player's screen may show, and nothing else. A traveller's
       character is public in the game itself; no other one is here. */
    function publicState() {
      if (!S.isNight) { dusk = null; held = false; }
      else if (!dusk) { dusk = {}; S.players.forEach(function (p) { dusk[p.k] = { d: p.isDead, v: p.isVoteless }; }); }
      var kept = false, t = G.timer(), sc = G.script();
      var out = {
        script: sc.name, phase: G.phaseName(), day: S.day, night: S.isNight,
        players: S.players.map(function (p) {
          var was = dusk && dusk[p.k];
          if (was && was.d !== p.isDead) kept = true;
          return { k: p.k, name: p.name, pronouns: p.pronouns, isDead: was ? was.d : p.isDead, isVoteless: was ? was.v : p.isVoteless,
            role: p.role && p.role.team === 'traveller' ? p.role.id : '' };
        }),
        fabled: S.fabled.map(function (r) { return r.id; }),
        nomination: S.nomination, nid: nomId(), votes: S.nomination ? S.players.map(function (p, i) { return !!S.votes[i]; }) : [], sweep: G.sweep(), marked: S.marked,
        timer: t ? { total: t.total, left: t.end ? 0 : t.left, end: t.end ? t.end + skew : 0 } : null
      };
      if (kept && !held) { held = true; G.toast('Players see this at dawn.'); }
      return JSON.stringify(out);
    }
    function publicLog() {
      return JSON.stringify({
        log: S.log.filter(function (e) { return !(S.isNight && e.n && e.d === S.day); }),
        history: S.history.slice(-100).map(function (h) { return { nominator: h.nominator, nominee: h.nominee, type: h.type, majority: h.majority, votes: h.votes, day: h.day, ak: h.ak, bk: h.bk }; })
      });
    }
    function publish() {
      pubTimer = 0;
      if (!room || !room.host || !ws || ws.readyState !== 1 || !isLoaded) return;
      if (scriptOf !== G.script()) {
        scriptOf = G.script();
        var sc = JSON.stringify(G.scriptData());
        if (sc !== lastScript) { lastScript = sc; send({ t: 'script', data: sc }); }
      }
      var log = publicLog(), pub = publicState();
      if (log !== lastLog) { lastLog = log; send({ t: 'log', data: log }); }
      if (pub !== lastPub) { lastPub = pub; send({ t: 'state', pub: pub }); }
      // Night brings quiet, morning ends it; the Storyteller can switch it in between.
      if (night !== S.isNight) { night = S.isNight; if (view && view.room.hush !== night) send({ t: 'room', hush: night }); }
      // The characters were taken back: so are the ones players hold.
      if (!G.hasRoles() && Object.keys(cards).length) { cards = {}; send({ t: 'cards', cards: {} }); }
    }
    function vote(m) {
      var i = seatIndex(m.k);
      if (i < 0 || !S.nomination || m.n !== nomId() || G.passed(i)) return;
      if (!L.canVote(S.players[i], S.players[S.nomination[1]]) || !!S.votes[i] === m.up) return;
      S.votes[i] = m.up; G.changed();
    }
    // `as` names what a character that does not know itself is told it is.
    function sendCards(seats) {
      G.startSend(function (as) {
        S.players.forEach(function (p) {
          if (seats && seats.indexOf(p.k) < 0) return;
          if (p.role) cards[p.k] = (as[p.k] || p.role).id; else delete cards[p.k];
        });
        if (send({ t: 'cards', cards: cards })) G.toast(seats ? 'Sent.' : 'Everyone has been sent their character.');
      }, seats);
    }
    function seatEveryone() {
      var list = [], free = S.players.filter(function (p) { return !inSeat(p.k); });
      view.people.filter(function (p) { return !p.host && !p.seat; }).forEach(function (p) {
        // A seat already carrying their name, or a new one.
        var j = free.findIndex(function (q) { return q.name.trim().toLowerCase() === p.name.trim().toLowerCase(); }), q = j >= 0 ? free.splice(j, 1)[0] : null;
        if (!q && S.players.length < L.MAX_PLAYERS) { q = G.newSeat(p.name); S.players.push(q); }
        if (q) list.push([p.id, q.k]);
      });
      G.changed(); publish();
      if (list.length) send({ t: 'seat', list: list });
    }

    /* ── on the table ── */
    LIVE.drawn = function () { if (meHost() && !pubTimer) pubTimer = setTimeout(publish, 40); };
    LIVE.height = function () { var el = document.getElementById('gm-live'); return el && !el.hidden ? el.offsetHeight : 0; };
    var own = null;                // a player's own notes: {seat: {role, note}}
    function mineNotes() {
      if (!own) { try { own = JSON.parse(localStorage.getItem('botc_room_own')) || {}; } catch (e) { own = {}; } if (!room || own.code !== room.code) own = { code: room ? room.code : '', seats: {} }; }
      return own.seats;
    }
    function keepOwn() { try { localStorage.setItem('botc_room_own', JSON.stringify(own)); } catch (e) {} }
    LIVE.seat = function (p) {
      var who = inSeat(p.k), out = { cls: [], state: [], badge: '', face: null };
      if (!view) return out;
      if (who) {
        out.cls.push(who.on ? 'l-on' : 'l-off');
        if (loud[who.id]) out.cls.push('l-loud');
        if (who.id === view.me.id) { out.cls.push('l-me'); out.state.push('you'); }
        else if (!who.on) out.state.push('away');
        if (who.hand && !S.nomination) out.badge += '<span class="gm-badge gm-b-hand" data-key="up">' + I.hand + '</span>';
        if (who.mic) out.badge += '<span class="gm-badge l-mic" data-key="mic">' + (who.muted || who.mic === 'quiet' ? I.micoff : who.mic === 'listen' ? I.ear : I.mic) + '</span>';
        if (who.talk) { out.cls.push('l-talk'); out.state.push('in a private talk'); }
      }
      if (LIVE.guest) {
        var o = mineNotes()[p.k];
        if (p.role) out.face = p.role;                                   // a traveller, known to all
        else if (o && o.role && G.role(o.role)) { out.face = G.role(o.role); out.cls.push('l-guess'); }
        if (o && o.note) out.badge += '<span class="gm-badge gm-b-note" data-key="note">' + G.MI.rename + '</span>';
      }
      return out;
    };
    function mySeat() { return view ? seatIndex(view.me.seat) : -1; }
    LIVE.voteHTML = function () {
      var i = mySeat(), nominee = S.players[S.nomination[1]];
      if (i < 0) return '';
      if (!L.canVote(S.players[i], nominee)) return '<p class="gm-aside">You have no vote token.</p>';
      if (G.passed(i)) return '<p class="gm-aside">' + (S.votes[i] ? 'Your vote is counted.' : 'You did not vote.') + '</p>';
      return '<div class="gm-acts">' + btn('l-vote', S.votes[i] ? 'Lower your hand' : 'Vote', S.votes[i] ? 'gm-purple' : 'gm-gold', ' aria-pressed="' + !!S.votes[i] + '"') + '</div>';
    };
    var aim = false;               // choosing somebody to nominate
    LIVE.tap = function (i) {
      if (aim) { aim = false; bar(); return send({ t: 'nominate', k: S.players[i].k }); }
      if (S.nomination && i === mySeat() && !G.passed(i) && L.canVote(S.players[i], S.players[S.nomination[1]])) return G.ACT['l-vote']();
      LIVE.openSeat(i);
    };
    var at = -1;                   // the seat a player's window is about, by key
    LIVE.openSeat = function (i) {
      var p = S.players[i], who = inSeat(p.k), me = view && view.me, o = mineNotes()[p.k] || {}, self = who && me && who.id === me.id;
      if (!me) return;
      at = p.k;
      var say = '<p class="gm-aside">' + (!who ? 'Nobody online is in this seat.' : self ? 'This is your seat.' : nameOf(who) + (who.on ? ' is here.' : ' is away.')) + '</p>' +
        (o.role && G.role(o.role) ? '<p class="gm-claim">Your guess: <b>' + esc(G.role(o.role).name) + '</b></p>' : '') + (o.note ? '<p class="gm-note" data-user-content>' + esc(o.note) + '</p>' : '');
      G.openModal(p.name, say + G.menuGroups([
        [!who && !me.seat ? it('l-sit', 'add', 'Sit here') : '', !who && me.seat ? it('l-sit', 'move', 'Move to this seat') : '',
          self && card ? it('l-card', 'role', 'Your character') : '',
          !S.isNight && S.day && !S.nomination && me.seat ? it('l-nominate', 'nominate', 'Nominate ' + esc(p.name)) : '',
          talkRow(who)],
        [it('l-guess', 'role', o.role ? 'Change your guess' : 'Guess their character'), it('l-own', 'rename', o.note ? 'Edit your note' : 'Write a note for yourself')],
        [self ? it('l-stand', 'remove', 'Leave this seat', 'gm-danger') : '']
      ]), 'gm-narrow');
    };
    function talkRow(who) {
      if (!who || !view || who.id === view.me.id || !who.on || !voice || !who.mic || view.room.hush) return '';
      var me = person(view.me.id);
      if (me.talk && me.talk === who.talk) return it('l-untalk', 'remove', 'Leave the private talk');
      return '<button type="button" class="gm-item" data-act="l-talk" data-id="' + esc(who.id) + '"><span class="gm-ii">' + G.MI.pronouns + '</span><span>' + (meHost() && who.talk ? 'Join their private talk' : 'Talk in private') + '</span></button>';
    }
    // Rows the Storyteller's seat menu gains while a room is open.
    LIVE.seatRows = function (i) {
      if (!view || !meHost()) return [];
      var p = S.players[i], who = inSeat(p.k), row = function (act, icon, label) {
        return '<button type="button" class="gm-item" data-act="' + act + '" data-id="' + (who ? esc(who.id) : '') + '"><span class="gm-ii">' + icon + '</span><span>' + label + '</span></button>';
      };
      if (!who) return [view.people.some(function (q) { return !q.host && !q.seat; }) ? row('l-people', I.people, 'Seat somebody here') : ''];
      var name = '<span data-user-content>' + esc(who.name) + '</span>';
      return [p.role ? row('l-sendone', G.MI.role, 'Send ' + name + ' their character' + (cards[p.k] ? '<small> (sent: ' + esc((G.role(cards[p.k]) || { name: 'a character' }).name) + ')</small>' : '')) : '',
        row('l-thread', I.note, 'Write to ' + name),
        voice && view.room.hush && who.mic ? (view.me.with === who.id ? row('l-without', I.quiet, 'Stop talking alone') : row('l-with', I.mic, 'Talk alone with ' + name)) : talkRow(who),
        who.mic && who.mic !== 'listen' ? row('l-mute', I.micoff, (who.muted ? 'Unmute ' : 'Mute ') + name) : '',
        row('l-free', G.MI.remove, 'Free this seat')];
    };
    LIVE.menuRows = function () {
      if (room) return ['<button type="button" class="gm-item" data-act="l-people"><span class="gm-ii">' + I.people + '</span><span>' + (meHost() ? 'Online room <small>' + room.code + '</small>' : 'Who is here') + '</span></button>', LIVE.guest ? it('l-leave', 'remove', 'Leave the room', 'gm-danger') : ''];
      return status && status.ready && status.mode !== 'off' ? ['<button type="button" class="gm-item" data-act="l-lobby"><span class="gm-ii">' + I.online + '</span><span>Play online</span></button>'] : [];
    };
    LIVE.cardButton = function () { return meHost() && view && view.people.length > 1 ? btn('l-cardsend', 'Send to a player', 'gm-purple') : ''; };

    /* ── the bar under the table ── */
    function key(act, icon, label, opts) {
      opts = opts || {};
      return '<button type="button" class="l-key' + (opts.cls ? ' ' + opts.cls : '') + '" data-key="' + act + '" data-act="' + act + '"' + (opts.on != null ? ' aria-pressed="' + !!opts.on + '"' : '') + (opts.title ? ' aria-label="' + esc(opts.title) + '"' : '') + '>' +
        icon + '<span' + (opts.raw ? ' data-user-content' : '') + '>' + label + '</span>' + (opts.n ? '<b class="l-n">' + opts.n + '</b>' : '') + '</button>';
    }
    function mine() { return view ? person(view.me.id) || {} : {}; }
    function names(list) { return list.map(function (p) { return nameOf(p); }).join(', ').replace(/, ([^,]*)$/, ' and $1'); }
    function bar() {
      var el = document.getElementById('gm-live');
      if (!room) {
        if (el && !el.hidden) { el.hidden = true; document.body.classList.remove('gm-online'); if (isLoaded) G.drawBoard(); }
        return;
      }
      if (!el) {
        el = document.createElement('div'); el.id = 'gm-live'; el.className = 'gm-live'; el.setAttribute('role', 'region'); el.setAttribute('aria-label', 'Online room');
        document.getElementById('gm-app').insertAdjacentElement('afterend', el);
      }
      document.body.classList.add('gm-online');
      var h0 = el.hidden ? 0 : el.offsetHeight, rows = [], keysHTML = '', me = view && view.me, my = mine();
      el.hidden = false;
      if (!view) rows.push('<p class="l-say" data-key="off">Connecting to ' + room.code + '&hellip;</p>');
      else {
        var host = view.people.filter(function (p) { return p.host; })[0], others = view.people.filter(function (p) { return p.talk && p.talk === my.talk && p.id !== me.id; });
        if (!meHost() && host && !host.on) rows.push('<p class="l-say" data-key="away">The Storyteller is away.</p>');
        if (aim) rows.push('<p class="l-say" data-key="aim">Tap who you nominate. ' + btn('l-unaim', 'Cancel') + '</p>');
        asks.forEach(function (a, i) {
          var from = person(a.from), k = a.kind;
          var text = k === 'sit' ? nameOf(from) + ' asks for the seat ' + nameOf(S.players[seatIndex(a.k)]) + '.' : k === 'nominate' ? nameOf(S.players[seatIndex(a.a)]) + ' nominates ' + nameOf(S.players[seatIndex(a.b)]) + '.' : nameOf(from) + ' wants to talk in private.';
          rows.push('<p class="l-say l-ask" data-key="ask' + esc(k + a.from) + '"><span>' + text + '</span>' + btn('l-yes', k === 'nominate' ? 'Open the vote' : k === 'sit' ? 'Allow' : 'Join', 'gm-gold', ' data-i="' + i + '"') + btn('l-no', k === 'talk' ? 'Not now' : 'No', '', ' data-i="' + i + '"') + '</p>');
        });
        if (voice && view.room.hush && my.mic) {
          rows.push('<p class="l-say" data-key="hush"><span>' + (meHost() ? (me.with ? 'Only ' + nameOf(person(me.with)) + ' hears you.' : 'Everyone hears only you.') : me.with ? 'You are alone with the Storyteller.' : 'Quiet. Only the Storyteller can be heard.') + '</span>' + (meHost() && me.with ? btn('l-without', 'Stop') : '') + '</p>');
        } else if (others.length) rows.push('<p class="l-say" data-key="talk"><span>In private with ' + names(others) + '.</span>' + btn('l-untalk', 'Leave') + '</p>');
        if (my.muted) rows.push('<p class="l-say" data-key="muted">The Storyteller muted you.</p>');
        var count = view.people.filter(function (p) { return p.on; }).length, news = Object.keys(unread).reduce(function (a, k) { return a + unread[k]; }, 0);
        keysHTML = key('l-people', I.people, meHost() ? room.code : 'Room', { n: count, title: 'Room ' + room.code + ', ' + count + ' here' });
        if (meHost()) {
          keysHTML += key('l-notes', I.note, 'Notes', { n: news, cls: news ? 'l-new' : '' });
          if (view.room.voice && voice) keysHTML += key('l-hush', I.quiet, 'Quiet', { on: view.room.hush });
        } else {
          keysHTML += me.seat ? (card ? key('l-card', G.MI.role, 'You are') : '') : key('l-seats', G.MI.add, 'Sit', { cls: 'l-new' });
          keysHTML += key('l-notes', I.note, 'Notes', { n: news, cls: news ? 'l-new' : '' }) + key('l-hand', I.hand, 'Hand', { on: my.hand });
          if (me.seat && S.day && !S.isNight && !S.nomination) keysHTML += key('l-aim', G.MI.nominate, 'Nominate', { on: aim });
        }
        if (view.room.voice) {
          keysHTML += !voice ? key('l-voice', I.phone, 'Join voice') : voice.busy() ? key('l-hang', I.phone, 'Joining') :
            (my.mic === 'listen' ? key('l-voice', I.ear, 'Listening') : key('l-mic', voice.muted() ? I.micoff : I.mic, voice.muted() ? 'Muted' : 'Mic on', { on: !voice.muted(), cls: loud[me.id] ? 'l-loud' : '' })) + key('l-hang', I.phone, 'Hang up', { cls: 'l-red' });
        }
      }
      G.morph(el, rows.join('') + (keysHTML ? '<div class="l-keys" data-key="keys">' + keysHTML + '</div>' : ''));
      if (el.offsetHeight !== h0 && isLoaded) G.drawBoard();
    }

    /* ── windows ── */
    function refresh() {
      var m = document.getElementById('gm-modal'), w = m && m.querySelector('[data-win]');
      if (w && WIN[w.dataset.win] && !(document.activeElement && document.activeElement.tagName === 'SELECT' && w.contains(document.activeElement))) WIN[w.dataset.win]();
    }
    var WIN = {
      people: function () {
        if (!view) return;
        var r = view.room, host = meHost(), seats = S.players;
        var body = '<div data-win="people">' + (host ? '<div class="l-code"><b>' + r.code + '</b>' + btn('l-copylink', 'Copy the link', 'gm-gold') + (navigator.share ? btn('l-share', 'Share') : '') + '</div>' +
          '<div class="l-ticks"><label class="gm-check"><input type="checkbox" data-live="locked"' + (r.locked ? ' checked' : '') + '> Lock the room</label>' +
          '<label class="gm-check"><input type="checkbox" data-live="open"' + (r.open ? ' checked' : '') + '> List it in the lobby (members only)</label></div>' : '') +
          '<ul class="l-people">' + view.people.map(function (p) {
            var self = p.id === view.me.id, id = ' data-id="' + esc(p.id) + '"', seat = seats[seatIndex(p.seat)];
            return '<li class="' + (p.on ? '' : 'off') + (loud[p.id] ? ' l-loud' : '') + '" data-key="p' + esc(p.id) + '"><span class="l-who">' + nameOf(p) + '<small>' + (p.host ? 'Storyteller' : host ? (p.guest ? 'Guest' : '') : seat ? 'Seat: <span data-user-content>' + esc(seat.name) + '</span>' : 'Watching') +
              (p.on ? '' : ' away') + (self ? ' (you)' : '') + '</small></span>' +
              (p.hand ? '<span class="l-tag">' + I.hand + '</span>' : '') + (p.mic ? '<span class="l-tag">' + (p.muted || p.mic === 'quiet' ? I.micoff : p.mic === 'listen' ? I.ear : I.mic) + '</span>' : '') +
              (host && !p.host ? '<select data-live="seat"' + id + ' aria-label="Seat for ' + esc(p.name) + '"><option value="0">No seat</option>' + seats.map(function (s, i) {
                var by = inSeat(s.k);
                return '<option value="' + s.k + '"' + (p.seat === s.k ? ' selected' : '') + (by && by !== p ? ' disabled' : '') + '>' + (i + 1) + '. ' + esc(s.name) + '</option>';
              }).join('') + '</select>' + (p.mic && p.mic !== 'listen' ? '<button type="button" class="l-mini" data-act="l-mute"' + id + '>' + (p.muted ? 'Unmute' : 'Mute') + '</button>' : '') +
                '<button type="button" class="l-mini" data-act="l-kick"' + id + '>Remove</button>' : '') +
              (self && !p.host ? '<button type="button" class="l-mini" data-act="l-name">Rename</button>' : '') + '</li>';
          }).join('') + '</ul>' +
          (host ? '<p class="gm-foot">' + (view.people.some(function (p) { return !p.host && !p.seat; }) ? btn('l-seatall', 'Seat everyone', 'gm-purple') : '') + (G.hasRoles() && view.people.some(function (p) { return p.seat; }) ? btn('l-sendall', 'Send the characters', 'gm-gold') : '') +
            (view.people.some(function (p) { return p.mic && !p.host; }) ? btn('l-muteall', 'Mute everyone') : '') + btn('l-end', 'Close the room') + '</p>' : '') + '</div>';
        G.openModal(host ? 'Online room' : r.title, body, 'gm-narrow');
      },
      card: function () {
        if (!card) return G.closeModal();
        var r = G.role(card.role);
        G.openModal('Your character', '<div data-win="card" class="gm-card gm-pass">' + (!cardShown ? btn('l-peek', 'Show my character', 'gm-gold') : r ? '<span class="gm-token gm-show">' + G.tokenHTML(r) + '</span><span class="gm-passname ' + G.teamClass(r) + '" data-user-content>' + esc(r.name) + '</span>' +
          '<p class="gm-ability" data-user-content>' + esc(r.ability) + '</p>' + btn('l-peek', 'Hide') : '<p>This character is not on the script.</p>') + '</div>', 'gm-cardwin');
      }
    };
    // Notes between one player and the Storyteller.
    function thread(id) {
      delete unread[id];
      var who = person(id), list = notes[id] || [], host = meHost(), draft = document.querySelector('#gm-modal [data-thread="' + CSS.escape(id) + '"] textarea');
      var kept = draft ? draft.value : '';
      G.openModal(host ? 'Notes with ' + (who ? who.name : 'a player') : 'Notes with the Storyteller', '<div data-thread="' + esc(id) + '"><ul class="l-notes">' + (list.map(function (e) {
        return '<li class="' + (e.st === host ? 'l-mine' : '') + '" data-user-content>' + esc(e.text) + (Array.isArray(e.roles) ? '<span class="gm-bluffshow">' + e.roles.map(function (r) {
          r = G.role(r); return r ? '<span><span class="gm-token gm-small">' + G.tokenHTML(r) + '</span><b>' + esc(r.name) + '</b></span>' : '';
        }).join('') + '</span>' : '') + '</li>';
      }).join('') || '<li class="gm-none">Nothing yet. Only the two of you see these.</li>') + '</ul><form class="gm-ask gm-askl" data-live="note" data-id="' + esc(id) + '"><textarea rows="2" maxlength="500" aria-label="Note"></textarea>' +
        '<button type="submit" class="gm-btn gm-gold">Send</button></form></div>', 'gm-narrow');
      var ta = document.querySelector('#gm-modal textarea'), ul = document.querySelector('.l-notes');
      if (ta && kept) ta.value = kept;
      if (ul) ul.scrollTop = ul.scrollHeight;
      bar();
    }
    function pickPerson(title, act) {
      G.openModal(title, G.menuGroups([view.people.filter(function (p) { return !p.host; }).map(function (p) {
        return '<button type="button" class="gm-item" data-act="' + act + '" data-id="' + esc(p.id) + '"><span class="gm-ii">' + I.people + '</span><span><span data-user-content>' + esc(p.name) + '</span>' +
          (unread[p.id] ? ' <small>' + unread[p.id] + ' new</small>' : p.on ? '' : ' <small>away</small>') + '</span></button>';
      })]) || '<p>Nobody has joined yet.</p>', 'gm-narrow');
    }
    function joinWindow(code, why, login) {
      // The Storyteller following their own link: back to the Grimoire, or a player's view of it.
      var own = keys()[code + ':host'] ? '<p class="gm-foot">' + btn('l-home', 'Open my Grimoire', 'gm-purple') + '</p><p class="gm-aside">This is your own room. Join below to see what a player sees.</p>' : '';
      G.openModal('Join a game', '<div data-live="join">' + own + (why ? '<p class="gm-warn">' + esc(why) + '</p>' : '') + '<p id="l-peekroom" class="gm-aside"></p>' +
        (login ? '<p class="gm-foot"><a class="gm-btn gm-gold" href="login?next=' + encodeURIComponent('/grimoire?room=' + code) + '">Log in</a></p>' :
          '<form class="gm-ask l-form" data-live="join" data-code="' + esc(code) + '"><label>Your name<input type="text" name="name" maxlength="30" autocomplete="nickname" required value="' + esc(myName() || (status && status.user ? status.user.name : '')) + '"></label><button type="submit" class="gm-btn gm-gold">Join</button></form>') + '</div>', 'gm-narrow');
      call('room/' + code).then(function (r) {
        var el = document.getElementById('l-peekroom');
        if (el) el.innerHTML = '<b data-user-content>' + esc(r.title) + '</b>, run by <span data-user-content>' + esc(r.host) + '</span>' + (r.locked ? '. Locked.' : '. ' + r.people + ' here.');
      }, function (e) {
        G.openModal('Join a game', '<p>' + esc(e.message) + '</p><p class="gm-foot">' + btn('l-home', 'Open my own Grimoire', 'gm-gold') + '</p>', 'gm-narrow');
      });
    }
    function lobby() {
      var can = status && status.canHost, mineOpen = status && status.mine;
      G.openModal('Play online', '<form class="gm-ask l-form" data-live="code"><label>Room code<input type="text" name="code" maxlength="6" minlength="6" autocomplete="off" autocapitalize="characters" spellcheck="false" required></label><button type="submit" class="gm-btn gm-gold">Join</button></form>' +
        '<h3>Open rooms</h3><div id="l-rooms" class="gm-menu"><p class="gm-none">Loading&hellip;</p></div><h3>Be the Storyteller</h3>' +
        (mineOpen ? '<p>You have a room open: <b data-user-content>' + esc(mineOpen.title) + '</b> (' + esc(mineOpen.code) + ').</p><p class="gm-foot">' + btn('l-resume', 'Carry on here', 'gm-gold') + btn('l-shut', 'Close it') + '</p><p class="gm-aside">Carrying on shows its players the game on this screen.</p>'
          : can ? '<form class="gm-ask l-form" data-live="make"><label>Name of the game<input type="text" name="title" maxlength="60" autocomplete="off" required value="' + esc((status.user ? status.user.name + '\u2019s game' : '')) + '"></label>' +
            '<label class="gm-check"><input type="checkbox" name="open"> List it in the lobby (members only)</label><button type="submit" class="gm-btn gm-gold">Open a room</button></form>'
          : status && status.user ? '<p>Online play is still being tested. Only admins can open rooms.</p>' : '<p class="gm-foot"><a class="gm-btn gm-purple" href="login?next=%2Fgrimoire%3Flobby%3D1">Log in to open a room</a></p>'), 'gm-narrow');
      call('rooms').then(function (d) {
        var el = document.getElementById('l-rooms');
        if (el) el.innerHTML = d.rooms.length ? '<div class="gm-group">' + d.rooms.map(function (r) {
          return '<a class="gm-item" href="?room=' + esc(r.code) + '"><span class="gm-ii">' + I.people + '</span><span><span data-user-content>' + esc(r.title) + '</span> <small><span data-user-content>' + esc(r.host) + '</span>' + (r.script ? ', <span data-user-content>' + esc(r.script) + '</span>' : '') + ', ' + r.people + ' here' + (r.phase ? ', ' + esc(r.phase) : '') + '</small></span></a>';
        }).join('') + '</div>' : '<p class="gm-none">None right now.</p>';
      }, function (e) { var el = document.getElementById('l-rooms'); if (el) el.innerHTML = '<p class="gm-none">' + esc(e.message) + '</p>'; });
    }

    /* ── voice ── */
    function startVoice() {
      if (voice && !voice.busy() && mine().mic !== 'listen') return;
      if (voice) { voice.stop(); voice = null; }
      var w = window.BotcData && window.BotcData.script ? window.BotcData.script('assets/grimoire-voice.js') : new Promise(function (ok, no) {
        var s = document.createElement('script'); s.src = 'assets/grimoire-voice.js'; s.onload = ok; s.onerror = no; document.head.appendChild(s);
      });
      w.then(function () {
        if (!room || voice) return;
        var v = voice = window.GrimoireVoice({
          send: function (m) { return ws && ws.readyState === 1 ? (ws.send(JSON.stringify(Object.assign({ t: 'v' }, m))), true) : false; },
          changed: function () { if (voice === v) { v.sync(view ? view.me.ears : null, mine()); bar(); } },
          say: function (text) { G.toast(text); },
          failed: function (text) { if (voice === v) { voice = null; if (up()) send({ t: 'v-leave' }); bar(); } G.toast(text); },
          loud: function (ids) { loud = {}; ids.forEach(function (id) { loud[id || (view && view.me.id)] = 1; }); paintLoud(); }
        });
        v.start(); bar();
      }, function () { G.toast('Voice could not load.'); });
    }
    // Who is speaking changes several times a second: classes only, no redraw.
    function paintLoud() {
      if (!view) return;
      S.players.forEach(function (p) {
        var el = document.querySelector('#gm-board > [data-key="s' + p.k + '"]'), who = inSeat(p.k);
        if (el) el.classList.toggle('l-loud', !!(who && loud[who.id]));
      });
      document.querySelectorAll('.l-people li').forEach(function (li) { li.classList.toggle('l-loud', !!loud[String(li.dataset.key || '').slice(1)]); });
      var b = document.querySelector('#gm-live [data-key="l-mic"]');
      if (b) b.classList.toggle('l-loud', !!loud[view.me.id]);
    }

    /* ── presses ── */
    function idOf(el) { return el && el.dataset ? el.dataset.id : ''; }
    Object.assign(G.ACT, {
      'l-lobby': function () { call('status').then(function (d) { status = d; lobby(); }, function (e) { G.toast(e.message); }); },
      'l-home': function () { location.href = location.pathname; },
      'l-back': function () { G.closeModal(); join(over.code, over.token, over.host); },
      'l-leave': function () { G.sure('Leave the room?', 'Leave').then(function (ok) { if (ok) { send({ t: 'leave' }); over('You left the room.'); } }); },
      'l-people': function () { WIN.people(); },
      'l-copylink': function () { G.copy(link(room.code)); },
      'l-share': function () { navigator.share({ title: view.room.title, url: link(room.code) }).catch(function () {}); },
      'l-seatall': seatEveryone,
      'l-sendall': function () { sendCards(null); },
      'l-sendone': function () { sendCards([S.players[G.target()].k]); },
      'l-end': function () { G.sure('Close the room for everyone?', 'Close').then(function (ok) { if (ok && send({ t: 'end' })) over('The room is closed.'); }); },
      'l-kick': function (el) {
        var p = person(idOf(el));
        if (p) G.sure('Remove ' + p.name + '?', 'Remove').then(function (ok) { if (ok) send({ t: 'kick', id: p.id }); WIN.people(); });
      },
      'l-mute': function (el) { var p = person(idOf(el)); if (p) send({ t: 'mute', id: p.id, on: !p.muted }); if (!document.querySelector('[data-win="people"]')) G.closeModal(); },
      'l-muteall': function () { send({ t: 'mute', id: '*', on: true }); },
      'l-free': function (el) { send({ t: 'seat', list: [[idOf(el), 0]] }); G.closeModal(); },
      'l-name': function () {
        G.ask('Your name', mine().name).then(function (n) { if (n) { room.name = n.slice(0, 30); try { localStorage.setItem('botc_room_name', room.name); } catch (e) {} send({ t: 'name', name: room.name }); } });
      },
      'l-sit': function () { send({ t: 'sit', k: at }); G.closeModal(); },
      'l-stand': function () { send({ t: 'sit', k: 0 }); G.closeModal(); },
      'l-seats': function () {
        var free = S.players.filter(function (p) { return !inSeat(p.k); });
        G.openModal('Take a seat', free.length ? G.menuGroups([free.map(function (p) {
          return '<button type="button" class="gm-item" data-act="l-sitat" data-id="' + p.k + '"><span class="gm-ii">' + G.MI.add + '</span><span data-user-content>' + esc(p.name) + '</span></button>';
        })]) : '<p>No free seats yet. The Storyteller adds them.</p>', 'gm-narrow');
      },
      'l-sitat': function (el) { send({ t: 'sit', k: +idOf(el) }); G.closeModal(); },
      'l-hand': function () { send({ t: 'hand', up: !mine().hand }); },
      'l-vote': function () { var i = mySeat(); if (i >= 0 && S.nomination) send({ t: 'vote', up: !S.votes[i], n: nid }); },
      'l-aim': function () { aim = !aim; bar(); }, 'l-unaim': function () { aim = false; bar(); },
      'l-nominate': function () { send({ t: 'nominate', k: at }); G.closeModal(); },
      'l-yes': function (el) {
        var a = asks[+el.dataset.i]; if (!a) return;
        asks.splice(+el.dataset.i, 1);
        if (a.kind === 'sit') send({ t: 'seat', list: [[a.from, a.k]] });
        else if (a.kind === 'talk') send({ t: 'answer', to: a.from, yes: true });
        else if (S.nomination) { asks.push(a); G.toast('Close the vote under way first.'); }
        else { var x = seatIndex(a.a), y = seatIndex(a.b); if (x >= 0 && y >= 0) G.nominate(x, y); }
        bar();
      },
      'l-no': function (el) { var a = asks[+el.dataset.i]; if (!a) return; asks.splice(+el.dataset.i, 1); if (a.kind === 'talk') send({ t: 'answer', to: a.from, yes: false }); bar(); },
      'l-card': function () { cardShown = false; WIN.card(); },
      'l-peek': function () { cardShown = !cardShown; WIN.card(); },
      'l-notes': function () { if (meHost()) pickPerson('Notes', 'l-thread'); else thread(view.me.id); },
      'l-thread': function (el) { thread(idOf(el)); },
      'l-cardsend': function () { var c = G.card(); if (c && (c.text || c.roles.length)) pickPerson('Send to', 'l-cardto'); else G.toast('Write something or add a character.'); },
      'l-cardto': function (el) { var c = G.card(); if (send({ t: 'note', to: idOf(el), text: c.text, roles: c.roles.map(function (r) { return r.id; }) })) { G.closeModal(); G.toast('Sent.'); } },
      'l-guess': function () {
        var k = at, now = (mineNotes()[k] || {}).role;
        G.openPicker('Your guess', [{ label: 'Characters', items: G.script().roles }, { label: 'Other Travellers', items: G.travellers() }], function (r) { return G.pickHTML(r, 'l-guessed', r.id === now); }, G.roleText,
          now ? '<p class="gm-foot">' + btn('l-guessed', 'No guess', '', ' data-id=""') + '</p>' : '');
      },
      'l-guessed': function (el) { var o = mineNotes(); o[at] = Object.assign({}, o[at], { role: idOf(el) }); keepOwn(); G.closeModal(); G.drawBoard(); },
      'l-own': function () {
        var o = mineNotes(), p = S.players[seatIndex(at)];
        G.openModal('Note on ' + p.name, '<form class="gm-ask gm-askl" data-live="own"><textarea rows="5" maxlength="400" aria-label="Note">' + esc((o[at] || {}).note || '') + '</textarea><button type="submit" class="gm-btn gm-gold">Save</button></form>', 'gm-narrow');
      },
      'l-reveal': function (el) {
        var side = idOf(el);
        send({ t: 'reveal', data: { side: side, seats: S.players.map(function (p) { return { name: p.name, dead: p.isDead, role: p.role ? p.role.id : '' }; }), bluffs: S.bluffs.filter(Boolean).map(function (r) { return r.id; }) } }) && G.toast('Everyone can see it.');
      },
      'l-resume': function () { reopen({}); },
      'l-shut': function () { call('room/' + status.mine.code + '/close', {}).then(function () { setKey(status.mine.code + ':host', null); status.mine = null; lobby(); }, function (e) { G.toast(e.message); }); },
      'l-voice': startVoice,
      'l-mic': function () { var off = voice.mute(!voice.muted()); send({ t: 'quiet', on: off }); bar(); },
      'l-hang': function () { if (voice) { voice.stop(); voice = null; } loud = {}; paintLoud(); if (up()) send({ t: 'v-leave' }); bar(); },
      'l-hush': function () { send({ t: 'room', hush: !view.room.hush }); },
      'l-with': function (el) { send({ t: 'with', id: idOf(el) }); G.closeModal(); },
      'l-without': function () { send({ t: 'with', id: '' }); G.closeModal(); },
      'l-talk': function (el) { send({ t: 'talk', to: idOf(el) }); G.closeModal(); },
      'l-untalk': function () { send({ t: 'talk', to: '' }); G.closeModal(); }
    });
    var nid = '';                  // the nomination on a player's screen
    var shown = GOT.state;
    GOT.state = function (m) { try { nid = String(JSON.parse(m.pub).nid || ''); } catch (e) {} if (!nid) { /* no vote open */ } else aim = false; shown(m); };
    function reopen(body) {
      return call('rooms', body).then(function (d) {
        if (status) status.mine = { code: d.code, title: d.title };
        setKey(d.code + ':host', { token: d.token });
        G.closeModal(); lastPub = lastLog = lastScript = ''; scriptOf = null; night = null;
        join(d.code, d.token, true);
        return d;
      }, function (e) { G.toast(e.message); });
    }
    document.addEventListener('submit', function (e) {
      var f = e.target, kind = f.dataset && f.dataset.live;
      if (!kind) return;
      e.preventDefault();
      if (kind === 'code') { var c = f.code.value.toUpperCase().replace(/[^A-Z]/g, ''); if (c.length === 6) location.href = '?room=' + c; else G.toast('A code is six letters.'); }
      if (kind === 'make') reopen({ title: f.title.value, open: f.open.checked }).then(function (d) { if (d) opened = true; });
      if (kind === 'join') {
        var name = f.elements.name.value.trim();
        if (!name) return;
        try { localStorage.setItem('botc_room_name', name); } catch (x) {}
        room = null; join(f.dataset.code, (keys()[f.dataset.code] || {}).token, false);
      }
      if (kind === 'note') {
        var ta = f.querySelector('textarea'), text = ta.value.trim();
        if (text && send({ t: 'note', to: f.dataset.id, text: text })) ta.value = '';
      }
      if (kind === 'own') { var o = mineNotes(); o[at] = Object.assign({}, o[at], { note: f.querySelector('textarea').value.trim().slice(0, 400) }); keepOwn(); G.closeModal(); G.drawBoard(); }
    });
    // A room just opened shows its code and link at once.
    var opened = false, people = GOT.people;
    GOT.people = function (m) { people(m); if (opened) { opened = false; WIN.people(); } };
    document.addEventListener('change', function (e) {
      var el = e.target, kind = el.dataset && el.dataset.live;
      if (kind === 'seat') { send({ t: 'seat', list: [[el.dataset.id, +el.value]] }); el.blur(); }
      if (kind === 'locked') send({ t: 'room', locked: el.checked });
      if (kind === 'open') send({ t: 'room', open: el.checked });
    });
    // Enter sends a note; Shift and Enter starts a new line.
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.target.closest && e.target.closest('form[data-live="note"]') && matchMedia('(pointer: fine)').matches) { e.preventDefault(); e.target.form.requestSubmit(); }
      if (e.key === 'Escape' && aim) { aim = false; bar(); }
    });
    window.addEventListener('beforeunload', function (e) { if (voice && room && room.host) e.preventDefault(); });

    var isLoaded = false;
    LIVE.ready = function () {
      isLoaded = true; readyNow();
      var host = hostKey();
      call('status').then(function (d) { status = d; if (!LIVE.guest && !room && asked.get('lobby') && d.ready && d.mode !== 'off') lobby(); return d; }, function () { return null; }).then(function () {
        if (!LIVE.guest) return;
        var had = keys()[wanted];
        if (had && had.token) join(wanted, had.token, false); else joinWindow(wanted);
      });
      if (!LIVE.guest && host) join(host.code, host.token, true);
      if (!LIVE.guest && (wanted || asked.get('lobby'))) history.replaceState(history.state, '', location.pathname);
    };
    return LIVE;
  };
})();
