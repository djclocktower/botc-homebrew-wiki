/* Grimoire: the game rules.
 *
 * Ported from Town Square (clocktower.live) by Steffen Baumgart (bra1n) and
 * contributors, https://github.com/bra1n/townsquare, version 2.16.2.
 * Copyright (C) the Town Square authors. Modified for botchomebrew.wiki.
 *
 * This file is free software: you can redistribute it and/or modify it under
 * the terms of the GNU General Public License as published by the Free
 * Software Foundation, version 3. It is distributed WITHOUT ANY WARRANTY.
 * The full text is in assets/grimoire-LICENSE.txt.
 *
 * The rule here is "their logic, our data": every function below does what
 * the named piece of Town Square does, and a deliberate difference is listed
 * in DIFFERENCES. migration/tests/grimoire.test.mjs runs the original
 * store/modules/players.js beside this file and compares the answers.
 *
 * No DOM, no fetch, no storage. Browser (window.GrimoireLogic) and Node.
 *
 * DIFFERENCES from Town Square, all three about data and none about rules:
 *  1. The team is spelled "traveller", as everywhere on this wiki.
 *  2. A player holds a role object or null; Town Square holds {} for none.
 *     Every test below reads "no role" the same way it does.
 *  3. The minion and demon info steps of the first night come from the
 *     caller (the wiki's night-order data) instead of being fixed at
 *     positions 5 and 8 of Town Square's own numbering. WHEN they are shown
 *     (more than six players) is Town Square's rule, unchanged.
 */
(function (root) {
  'use strict';

  // src/game.json: characters per team for 5 to 15 non-Traveller players.
  var GAME = [
    { townsfolk: 3, outsider: 0, minion: 1, demon: 1 },
    { townsfolk: 3, outsider: 1, minion: 1, demon: 1 },
    { townsfolk: 5, outsider: 0, minion: 1, demon: 1 },
    { townsfolk: 5, outsider: 1, minion: 1, demon: 1 },
    { townsfolk: 5, outsider: 2, minion: 1, demon: 1 },
    { townsfolk: 7, outsider: 0, minion: 2, demon: 1 },
    { townsfolk: 7, outsider: 1, minion: 2, demon: 1 },
    { townsfolk: 7, outsider: 2, minion: 2, demon: 1 },
    { townsfolk: 9, outsider: 0, minion: 3, demon: 1 },
    { townsfolk: 9, outsider: 1, minion: 3, demon: 1 },
    { townsfolk: 9, outsider: 2, minion: 3, demon: 1 }
  ];
  var TRAVELLER = 'traveller';
  var MAX_PLAYERS = 20;      // Menu.vue addPlayer: "if (this.players.length >= 20) return"

  function teamOf(player) { return player && player.role ? player.role.team : undefined; }
  function isTraveller(player) { return teamOf(player) === TRAVELLER; }

  // store/modules/players.js NEWPLAYER
  function newPlayer(name) {
    return { name: name || '', id: '', role: null, reminders: [], isVoteless: false, isDead: false, pronouns: '' };
  }

  // players.js getters.alive
  function alive(players) {
    return players.filter(function (p) { return !p.isDead; }).length;
  }
  // players.js getters.nonTravelers
  function nonTravellers(players) {
    return Math.min(players.filter(function (p) { return !isTraveller(p); }).length, 15);
  }
  // The row of GAME for this many players, or null under five
  // (RolesModal.vue opens only when nonTravelers >= 5).
  function composition(count) {
    return count >= 5 ? GAME[Math.min(count, 15) - 5] : null;
  }

  // TownInfo.vue computed.teams
  function teams(players) {
    var non = nonTravellers(players);
    var living = players.filter(function (p) { return p.isDead !== true; }).length;
    var out = { townsfolk: 0, outsider: 0, minion: 0, demon: 0 };
    var row = GAME[non - 5];
    if (row) { out.townsfolk = row.townsfolk; out.outsider = row.outsider; out.minion = row.minion; out.demon = row.demon; }
    out.traveller = players.length - non;
    out.alive = living;
    out.votes = living + players.filter(function (p) { return p.isDead === true && p.isVoteless !== true; }).length;
    out.enough = players.length - out.traveller >= 5;
    return out;
  }

  /* players.js getters.nightOrder: each player's (and each Fabled's) place
     in the two nights, counted among the characters IN PLAY. 0 is "does not
     act". Returned as a Map keyed by the player or Fabled object. */
  function nightOrder(players, fabled) {
    var firstNight = [0], otherNight = [0];
    function collect(role) {
      if (!role) return;
      if (role.firstNight && firstNight.indexOf(role.firstNight) < 0) firstNight.push(role.firstNight);
      if (role.otherNight && otherNight.indexOf(role.otherNight) < 0) otherNight.push(role.otherNight);
    }
    players.forEach(function (p) { collect(p.role); });
    (fabled || []).forEach(collect);
    firstNight.sort(function (a, b) { return a - b; });
    otherNight.sort(function (a, b) { return a - b; });
    var out = new Map();
    function place(key, role) {
      out.set(key, {
        first: Math.max(firstNight.indexOf(role ? role.firstNight : undefined), 0),
        other: Math.max(otherNight.indexOf(role ? role.otherNight : undefined), 0)
      });
    }
    players.forEach(function (p) { place(p, p.role); });
    (fabled || []).forEach(function (r) { place(r, r); });
    return out;
  }

  // The shuffle Town Square uses everywhere (randomize, assignRoles).
  function shuffled(list, rng) {
    rng = rng || Math.random;
    return list.map(function (a) { return [rng(), a]; })
      .sort(function (a, b) { return a[0] - b[0]; })
      .map(function (a) { return a[1]; });
  }

  /* RolesModal.vue selectRandomRoles: one random character per slot of the
     composition, per team, Travellers left out. Returns {team: [{role,
     selected}]} with every role of the script listed. */
  function selectRandomRoles(roles, count, rng) {
    rng = rng || Math.random;
    var selection = {};
    roles.forEach(function (role) {
      if (role.team === TRAVELLER) return;
      (selection[role.team] = selection[role.team] || []).push({ role: role, selected: 0 });
    });
    var row = GAME[Math.max(5, Math.min(count, 15)) - 5];
    Object.keys(row).forEach(function (team) {
      for (var x = 0; x < row[team]; x++) {
        if (!selection[team]) continue;
        var available = selection[team].filter(function (e) { return !e.selected; });
        if (available.length) available[Math.floor(rng() * available.length)].selected = 1;
      }
    });
    return selection;
  }
  function selectedCount(selection) {
    return Object.keys(selection).reduce(function (sum, team) {
      return sum + selection[team].reduce(function (a, e) { return a + e.selected; }, 0);
    }, 0);
  }
  // RolesModal.vue computed.hasSelectedSetupRoles
  function hasSetupRoles(selection) {
    return Object.keys(selection).some(function (team) {
      return selection[team].some(function (e) { return e.selected && e.role.setup; });
    });
  }
  /* RolesModal.vue assignRoles: deal the selected characters at random to
     the players who are not Travellers. Refused (false) when nothing is
     selected or more is selected than there are players to take one. */
  function assignRoles(players, selection, rng) {
    var total = selectedCount(selection);
    if (!total || total > nonTravellers(players)) return false;
    var pile = [];
    Object.keys(selection).forEach(function (team) {
      selection[team].forEach(function (e) { for (var i = 0; i < e.selected; i++) pile.push(e.role); });
    });
    pile = shuffled(pile, rng);
    players.forEach(function (p) {
      if (!isTraveller(p) && pile.length) p.role = pile.pop();
    });
    return true;
  }

  // players.js actions.clearRoles (Storyteller side): names stay, all else goes.
  function clearRoles(players) {
    return players.map(function (p) {
      var fresh = newPlayer(p.name);
      fresh.id = p.id; fresh.pronouns = p.pronouns;
      return fresh;
    });
  }

  /* Player.vue toggleStatus. In the public Town Square a tap walks alive ->
     dead -> dead with the vote token spent -> alive; in the Grimoire it is
     alive <-> dead, and coming back to life returns the vote token. */
  function toggleStatus(player, isPublic) {
    if (isPublic) {
      if (!player.isDead) player.isDead = true;
      else if (player.isVoteless) { player.isVoteless = false; player.isDead = false; }
      else player.isVoteless = true;
    } else {
      player.isDead = !player.isDead;
      if (player.isVoteless) player.isVoteless = false;
    }
    return player;
  }

  // players.js mutations.swap / move
  function swap(players, from, to) {
    var t = players[from]; players[from] = players[to]; players[to] = t;
    return players;
  }
  function move(players, from, to) {
    players.splice(to, 0, players.splice(from, 1)[0]);
    return players;
  }
  /* TownSquare.vue: where a [nominator, nominee] pair points after a seat is
     removed, swapped or moved. null means the vote is over. */
  function nominationAfterRemove(nomination, index) {
    if (!nomination) return nomination;
    if (nomination.indexOf(index) >= 0) return null;
    return nomination.map(function (n) { return n > index ? n - 1 : n; });
  }
  function nominationAfterSwap(nomination, from, to) {
    if (!nomination) return nomination;
    return nomination.map(function (n) { return n === from ? to : n === to ? from : n; });
  }
  function nominationAfterMove(nomination, from, to) {
    if (!nomination) return nomination;
    return nomination.map(function (n) {
      if (n === from) return to;
      if (n > from && n <= to) return n - 1;
      if (n < from && n >= to) return n + 1;
      return n;
    });
  }

  /* Vote.vue: the votes needed. Half the living players rounded up, or half
     of everybody when the nominee is a Traveller (an exile, where the dead
     vote freely). */
  function majority(players, nominee) {
    return isTraveller(nominee) ? Math.ceil(players.length / 2) : Math.ceil(alive(players) / 2);
  }
  // Vote.vue canVote, less the seat test: a spent vote token still votes on an exile.
  function canVote(player, nominee) {
    return !(player.isVoteless && !isTraveller(nominee));
  }
  /* Vote.vue computed.voters: who has a hand up, counted clockwise starting
     with the player after the nominee and ending on the nominee. */
  function voters(players, votes, nomineeIndex) {
    var names = players.map(function (p, i) { return votes[i] ? p : null; });
    return names.slice(nomineeIndex + 1).concat(names.slice(0, nomineeIndex + 1))
      .filter(function (p) { return !!p; });
  }
  // store/modules/session.js addHistory
  function historyEntry(players, nomination, votes, when) {
    var nominee = players[nomination[1]];
    var isExile = isTraveller(nominee);
    return {
      timestamp: when || new Date().toISOString(),
      nominator: players[nomination[0]].name,
      nominee: nominee.name,
      type: isExile ? 'Exile' : 'Execution',
      majority: Math.ceil(players.filter(function (p) { return !p.isDead || isExile; }).length / 2),
      votes: players.filter(function (p, i) { return votes[i]; }).map(function (p) { return p.name; })
    };
  }

  /* ReminderModal.vue computed.availableReminders. `roles` is the script,
     `otherTravellers` the Travellers from outside it. A character's own
     reminders are offered while it is in play or a bluff; its global ones
     always; then the three that belong to no character. */
  function availableReminders(roles, players, bluffs, fabled, otherTravellers) {
    var out = [];
    function add(role, list) {
      (list || []).forEach(function (name) { out.push({ role: role.id, name: name }); });
    }
    function inPlay(role) { return players.some(function (p) { return p.role && p.role.id === role.id; }); }
    roles.forEach(function (role) {
      if (inPlay(role)) add(role, role.reminders);
      else if ((bluffs || []).some(function (b) { return b && b.id === role.id; })) add(role, role.reminders);
      if (role.remindersGlobal && role.remindersGlobal.length) add(role, role.remindersGlobal);
    });
    (fabled || []).forEach(function (role) { add(role, role.reminders); });
    (otherTravellers || []).forEach(function (role) { if (inPlay(role)) add(role, role.reminders); });
    out.push({ role: 'good', name: 'Good' });
    out.push({ role: 'evil', name: 'Evil' });
    out.push({ role: 'custom', name: 'Custom note' });
    return out;
  }

  /* NightOrderModal.vue rolesFirstNight / rolesOtherNight: the night sheet.
     Every character of the script that acts (a Traveller only when it is in
     play), each with the players holding it, plus the Fabled in play, in
     night order. `info` is the minion and demon info steps ({id, name, team,
     firstNight, firstNightReminder}); they are listed only with more than
     six players. */
  function nightSheet(roles, players, fabled, info) {
    function holders(role) { return players.filter(function (p) { return p.role && p.role.id === role.id; }); }
    function build(key) {
      var list = [];
      if (key === 'firstNight' && players.length > 6) {
        (info || []).forEach(function (step) {
          list.push(Object.assign({}, step, {
            players: players.filter(function (p) { return teamOf(p) === step.team; })
          }));
        });
      }
      roles.forEach(function (role) {
        var who = holders(role);
        if (role[key] && (role.team !== TRAVELLER || who.length)) list.push(Object.assign({ players: who }, role));
      });
      (fabled || []).filter(function (f) { return f[key]; })
        .forEach(function (f) { list.push(Object.assign({ players: [] }, f)); });
      return list.sort(function (a, b) { return a[key] - b[key]; });
    }
    return { first: build('firstNight'), other: build('otherNight') };
  }

  /* store/index.js setCustomRoles, for a pasted or uploaded script JSON: an
     entry naming a known character is that character; anything else must
     carry a name, an ability and a team or it is dropped; night numbers are
     made positive; Fabled are split off. `known(id)` looks a character up. */
  function cleanId(id) { return String(id == null ? '' : id).toLocaleLowerCase().replace(/[^a-z0-9]/g, ''); }
  function customRoles(entries, known) {
    var roles = [], fabled = [], meta = null;
    (Array.isArray(entries) ? entries : []).forEach(function (entry) {
      if (typeof entry === 'string') entry = { id: entry };
      if (!entry || typeof entry !== 'object') return;
      if (entry.id === '_meta') { meta = entry; return; }
      var id = cleanId(entry.id);
      var found = known ? known(id, entry) : null;
      var role = found;
      if (!role) {
        role = Object.assign({
          id: '', name: '', image: '', ability: '', edition: 'custom',
          firstNight: 0, firstNightReminder: '', otherNight: 0, otherNightReminder: '',
          reminders: [], remindersGlobal: [], setup: false, team: 'townsfolk', isCustom: true
        }, entry);
        role.id = id;
        if (role.team === 'traveler') role.team = TRAVELLER;
        role.firstNight = Math.abs(Number(role.firstNight) || 0);
        role.otherNight = Math.abs(Number(role.otherNight) || 0);
      }
      if (!(role.name && role.ability && role.team)) return;
      (role.team === 'fabled' || role.team === 'loric' ? fabled : roles).push(role);
    });
    return { roles: roles, fabled: fabled, meta: meta };
  }

  var api = {
    GAME: GAME, MAX_PLAYERS: MAX_PLAYERS, TRAVELLER: TRAVELLER,
    newPlayer: newPlayer, alive: alive, nonTravellers: nonTravellers, composition: composition,
    teams: teams, nightOrder: nightOrder, shuffled: shuffled,
    selectRandomRoles: selectRandomRoles, selectedCount: selectedCount, hasSetupRoles: hasSetupRoles,
    assignRoles: assignRoles, clearRoles: clearRoles, toggleStatus: toggleStatus,
    swap: swap, move: move,
    nominationAfterRemove: nominationAfterRemove, nominationAfterSwap: nominationAfterSwap,
    nominationAfterMove: nominationAfterMove,
    majority: majority, canVote: canVote, voters: voters, historyEntry: historyEntry,
    availableReminders: availableReminders, nightSheet: nightSheet,
    customRoles: customRoles, cleanId: cleanId
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.GrimoireLogic = api;
})(typeof window !== 'undefined' ? window : this);
