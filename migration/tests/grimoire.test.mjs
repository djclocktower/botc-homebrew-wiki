// The Grimoire's rules are a port of Town Square's. These tests run the
// original (fixtures/townsquare, unmodified) beside the port on the same
// inputs; where the original lives inside a .vue file and cannot be loaded,
// the rule is asserted directly from its source.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import original from './fixtures/townsquare/players.mjs';

const require = createRequire(import.meta.url);
const L = require('../../assets/grimoire-logic.js');
const game = JSON.parse(readFileSync(new URL('./fixtures/townsquare/game.json', import.meta.url)));

// A seeded generator, so a failure can be replayed.
function rng(seed) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}
const TEAMS = ['townsfolk', 'outsider', 'minion', 'demon', 'traveller'];
function role(r, i) {
  return {
    id: 'r' + i, name: 'Role ' + i, team: TEAMS[Math.floor(r() * TEAMS.length)],
    firstNight: r() < 0.5 ? 0 : Math.ceil(r() * 60), otherNight: r() < 0.5 ? 0 : Math.ceil(r() * 60),
    reminders: ['A' + i], remindersGlobal: r() < 0.2 ? ['G' + i] : [], setup: r() < 0.2
  };
}
// The same table twice: ours (role or null, "traveller") and Town Square's
// (role or {}, "traveler").
function tables(r, n) {
  const ours = [], theirs = [];
  for (let i = 0; i < n; i++) {
    const has = r() < 0.85, ro = role(r, i);
    const dead = r() < 0.4, voteless = dead && r() < 0.5;
    ours.push({ name: 'P' + i, id: '', role: has ? ro : null, reminders: [], isDead: dead, isVoteless: voteless, pronouns: '' });
    theirs.push({ name: 'P' + i, id: '', role: has ? { ...ro, team: ro.team === 'traveller' ? 'traveler' : ro.team } : {}, reminders: [], isDead: dead, isVoteless: voteless, pronouns: '' });
  }
  return { ours, theirs };
}

test('grimoire: the composition table is Town Square\'s', () => {
  assert.deepEqual(L.GAME, game);
  for (let n = 5; n <= 15; n++) {
    const row = L.composition(n);
    assert.equal(row.townsfolk + row.outsider + row.minion + row.demon, n);
  }
  assert.equal(L.composition(4), null);
  assert.deepEqual(L.composition(20), game[10]);
});

test('grimoire: alive, non-Travellers and night order match the original', () => {
  const r = rng(7);
  for (let round = 0; round < 400; round++) {
    const { ours, theirs } = tables(r, Math.floor(r() * 21));
    const fabled = r() < 0.5 ? [role(r, 90), role(r, 91)] : [];
    assert.equal(L.alive(ours), original.getters.alive({ players: theirs }));
    assert.equal(L.nonTravellers(ours), original.getters.nonTravelers({ players: theirs }));
    const a = L.nightOrder(ours, fabled);
    const b = original.getters.nightOrder({ players: theirs, fabled });
    ours.forEach((p, i) => assert.deepEqual(a.get(p), b.get(theirs[i])));
    fabled.forEach(f => assert.deepEqual(a.get(f), b.get(f)));
  }
});

test('grimoire: swap and move match the original', () => {
  const r = rng(11);
  for (let round = 0; round < 200; round++) {
    const n = 2 + Math.floor(r() * 18);
    const from = Math.floor(r() * n), to = Math.floor(r() * n);
    const a = Array.from({ length: n }, (_, i) => i), b = { players: a.slice() };
    original.mutations.swap(b, [from, to]);
    assert.deepEqual(L.swap(a.slice(), from, to), b.players);
    const c = { players: a.slice() };
    original.mutations.move(c, [from, to]);
    assert.deepEqual(L.move(a.slice(), from, to), c.players);
  }
});

test('grimoire: a random selection fills the composition exactly', () => {
  const r = rng(3);
  const roles = [];
  let i = 0;
  for (const [team, n] of [['townsfolk', 13], ['outsider', 4], ['minion', 4], ['demon', 4], ['traveller', 5]]) {
    for (let k = 0; k < n; k++) roles.push({ id: 'x' + (i++), team, name: team + k, reminders: [] });
  }
  for (let n = 5; n <= 15; n++) {
    const sel = L.selectRandomRoles(roles, n, r);
    assert.equal(sel.traveller, undefined);
    for (const team of Object.keys(game[n - 5])) {
      assert.equal(sel[team].filter(e => e.selected).length, game[n - 5][team], team + ' at ' + n);
    }
    assert.equal(L.selectedCount(sel), n);
  }
  // A script short of a team takes what there is, as the original does.
  const few = L.selectRandomRoles(roles.filter(x => x.team !== 'outsider'), 9, r);
  assert.equal(L.selectedCount(few), 7);
});

test('grimoire: dealing gives every selected character out once and skips Travellers', () => {
  const r = rng(5);
  const roles = [];
  for (let k = 0; k < 20; k++) roles.push({ id: 't' + k, team: 'townsfolk' });
  for (let k = 0; k < 4; k++) roles.push({ id: 'o' + k, team: 'outsider' }, { id: 'm' + k, team: 'minion' }, { id: 'd' + k, team: 'demon' });
  for (let n = 5; n <= 15; n++) {
    const players = Array.from({ length: n + 2 }, (_, k) => L.newPlayer('P' + k));
    const gunslinger = { id: 'gunslinger', team: 'traveller' };
    players[1].role = gunslinger; players[4].role = gunslinger;
    assert.equal(L.nonTravellers(players), n);
    const sel = L.selectRandomRoles(roles, n, r);
    assert.equal(L.assignRoles(players, sel, r), true);
    assert.equal(players[1].role, gunslinger);
    assert.equal(players[4].role, gunslinger);
    const dealt = players.filter(p => p.role !== gunslinger).map(p => p.role.id).sort();
    const chosen = Object.values(sel).flat().filter(e => e.selected).map(e => e.role.id).sort();
    assert.deepEqual(dealt, chosen);
  }
  // Nothing selected, or more than there are players: refused.
  const three = Array.from({ length: 3 }, () => L.newPlayer('x'));
  assert.equal(L.assignRoles(three, L.selectRandomRoles(roles, 5, r), r), false);
  assert.equal(L.assignRoles(three, { townsfolk: [{ role: roles[0], selected: 0 }] }, r), false);
});

test('grimoire: a tap on a player walks the states Town Square walks', () => {
  const p = L.newPlayer('A');
  L.toggleStatus(p, true); assert.deepEqual([p.isDead, p.isVoteless], [true, false]);
  L.toggleStatus(p, true); assert.deepEqual([p.isDead, p.isVoteless], [true, true]);
  L.toggleStatus(p, true); assert.deepEqual([p.isDead, p.isVoteless], [false, false]);
  L.toggleStatus(p, false); assert.deepEqual([p.isDead, p.isVoteless], [true, false]);
  p.isVoteless = true;
  L.toggleStatus(p, false); assert.deepEqual([p.isDead, p.isVoteless], [false, false]);
});

test('grimoire: majority, vote tokens and the vote log', () => {
  const players = Array.from({ length: 9 }, (_, k) => L.newPlayer('P' + k));
  players[8].role = { id: 'beggar', team: 'traveller' };
  players[0].isDead = true; players[1].isDead = true; players[1].isVoteless = true;
  // 7 alive: an execution needs 4; an exile counts all 9 and needs 5.
  assert.equal(L.majority(players, players[2]), 4);
  assert.equal(L.majority(players, players[8]), 5);
  assert.equal(L.canVote(players[1], players[2]), false);
  assert.equal(L.canVote(players[1], players[8]), true);
  assert.equal(L.canVote(players[0], players[2]), true);
  const t = L.teams(players);
  assert.deepEqual([t.alive, t.votes, t.traveller], [7, 8, 1]);
  assert.deepEqual([t.townsfolk, t.outsider, t.minion, t.demon], [5, 1, 1, 1]);
  // Hands are counted clockwise from the player after the nominee.
  const votes = []; votes[1] = true; votes[3] = true; votes[7] = true;
  assert.deepEqual(L.voters(players, votes, 2).map(p => p.name), ['P3', 'P7', 'P1']);
  const e = L.historyEntry(players, [5, 2], votes, 'now');
  assert.deepEqual(e, { timestamp: 'now', nominator: 'P5', nominee: 'P2', type: 'Execution', majority: 4, votes: ['P1', 'P3', 'P7'] });
  assert.equal(L.historyEntry(players, [5, 8], votes, 'now').type, 'Exile');
  assert.equal(L.historyEntry(players, [5, 8], votes, 'now').majority, 5);
});

test('grimoire: a nomination follows its players when seats change', () => {
  assert.equal(L.nominationAfterRemove([2, 5], 5), null);
  assert.deepEqual(L.nominationAfterRemove([2, 5], 3), [2, 4]);
  assert.deepEqual(L.nominationAfterSwap([2, 5], 5, 0), [2, 0]);
  assert.deepEqual(L.nominationAfterMove([2, 5], 2, 6), [6, 4]);
  assert.deepEqual(L.nominationAfterMove([2, 5], 6, 0), [3, 6]);
});

test('grimoire: reminders on offer', () => {
  const ww = { id: 'washerwoman', team: 'townsfolk', reminders: ['Townsfolk', 'Wrong'], remindersGlobal: [] };
  const drunk = { id: 'drunk', team: 'outsider', reminders: [], remindersGlobal: ['Is The Drunk'] };
  const imp = { id: 'imp', team: 'demon', reminders: ['Dead'], remindersGlobal: [] };
  const spy = { id: 'spy', team: 'minion', reminders: ['Spied'], remindersGlobal: [] };
  const angel = { id: 'angel', team: 'fabled', reminders: ['Protected'] };
  const thief = { id: 'thief', team: 'traveller', reminders: ['Negative Vote'] };
  const players = [L.newPlayer('A'), L.newPlayer('B')];
  players[0].role = ww; players[1].role = thief;
  const got = L.availableReminders([ww, drunk, imp, spy], players, [spy], [angel], [thief]);
  assert.deepEqual(got.map(x => x.role + ':' + x.name), [
    'washerwoman:Townsfolk', 'washerwoman:Wrong', 'drunk:Is The Drunk', 'spy:Spied',
    'angel:Protected', 'thief:Negative Vote', 'good:Good', 'evil:Evil', 'custom:Custom note'
  ]);
});

test('grimoire: the night sheet', () => {
  const roles = [
    { id: 'poisoner', team: 'minion', firstNight: 17, otherNight: 7 },
    { id: 'imp', team: 'demon', firstNight: 0, otherNight: 24 },
    { id: 'chef', team: 'townsfolk', firstNight: 36, otherNight: 0 },
    { id: 'thief', team: 'traveller', firstNight: 1, otherNight: 1 }
  ];
  const info = [{ id: 'minioninfo', team: 'minion', firstNight: 5 }, { id: 'demoninfo', team: 'demon', firstNight: 8 }];
  const players = Array.from({ length: 7 }, (_, k) => L.newPlayer('P' + k));
  players[0].role = roles[0]; players[1].role = roles[1];
  let sheet = L.nightSheet(roles, players, [{ id: 'angel', team: 'fabled', firstNight: 2, otherNight: 0 }], info);
  // A Traveller nobody holds is left off; the info steps show at 7 players.
  assert.deepEqual(sheet.first.map(x => x.id), ['angel', 'minioninfo', 'demoninfo', 'poisoner', 'chef']);
  assert.deepEqual(sheet.first[1].players.map(p => p.name), ['P0']);
  assert.deepEqual(sheet.other.map(x => x.id), ['poisoner', 'imp']);
  players.pop();
  sheet = L.nightSheet(roles, players, [], info);
  assert.deepEqual(sheet.first.map(x => x.id), ['poisoner', 'chef']);
  players[2].role = roles[3];
  assert.equal(L.nightSheet(roles, players, [], info).first[0].id, 'thief');
});

test('grimoire: a script JSON keeps known characters and drops unusable entries', () => {
  const known = id => (id === 'imp' ? { id: 'imp', name: 'Imp', ability: 'x', team: 'demon' } : null);
  const got = L.customRoles([
    { id: '_meta', name: 'My Script', author: 'Me' }, 'Imp', { id: 'imp' },
    { id: 'Home_Brew', name: 'Homebrew', ability: 'Does a thing.', team: 'traveler', firstNight: -3 },
    { id: 'nameless', ability: 'x', team: 'townsfolk' },
    { id: 'story', name: 'Story', ability: 'x', team: 'fabled' }
  ], known);
  assert.equal(got.meta.name, 'My Script');
  assert.deepEqual(got.roles.map(r => r.id), ['imp', 'imp', 'homebrew']);
  assert.equal(got.roles[2].team, 'traveller');
  assert.equal(got.roles[2].firstNight, 3);
  assert.deepEqual(got.fabled.map(r => r.id), ['story']);
});

// ── saved-game fixtures (fixtures/grimoire) ──
// The tables the browser journeys in migration/tests/browser open. Here they
// are held to what the page's reader expects of a game file.
import { readdirSync } from 'node:fs';
const fixDir = new URL('./fixtures/grimoire/', import.meta.url);
const fixtures = readdirSync(fixDir).filter((f) => f.endsWith('.json')).map((f) => [f, JSON.parse(readFileSync(new URL(f, fixDir)))]);
const officialIds = new Set(JSON.parse(readFileSync(new URL('../../assets/roles.json', import.meta.url))).map((r) => 'off-' + r.id));

test('fixtures: every table is a version 1 game file with keys of its own', () => {
  assert.ok(fixtures.length >= 7);
  for (const [name, g] of fixtures) {
    assert.equal(g.v, 1, name);
    assert.ok(g.players.length <= L.MAX_PLAYERS, name);
    const keys = g.players.flatMap((p) => [p.k, ...p.reminders.map((r) => r.k)]);
    assert.equal(new Set(keys).size, keys.length, name + ': a key is used twice');
    for (const p of g.players) {
      assert.equal(typeof p.name, 'string', name);
      assert.ok(!p.isVoteless || p.isDead, name + ': a spent vote on a living player');
    }
    if (g.nomination) g.nomination.forEach((i) => assert.ok(i >= 0 && i < g.players.length, name));
    assert.ok(g.marked < g.players.length, name);
  }
});
test('fixtures: official tables name characters the roster has', () => {
  for (const [name, g] of fixtures) {
    if (g.script.kind !== 'edition') continue;
    for (const id of [...g.players.map((p) => p.role), ...g.bluffs].filter(Boolean)) assert.ok(officialIds.has(id), name + ': ' + id);
  }
});
test('fixtures: the eight-seat Baron table holds 3 Townsfolk and 3 Outsiders', () => {
  const g = fixtures.find(([n]) => n === 'eight-setup.json')[1];
  assert.deepEqual(L.composition(8), { townsfolk: 5, outsider: 1, minion: 1, demon: 1 });
  const roles = JSON.parse(readFileSync(new URL('../../assets/roles.json', import.meta.url)));
  const team = (id) => roles.find((r) => 'off-' + r.id === id).team;
  const count = (t) => g.players.filter((p) => team(p.role) === t).length;
  assert.deepEqual([count('townsfolk'), count('outsider'), count('minion'), count('demon')], [3, 3, 1, 1]);
});
test('fixtures: the custom script reads, its unfinished character left out', () => {
  const g = fixtures.find(([n]) => n === 'custom-incomplete.json')[1];
  const got = L.customRoles(g.script.json, () => null);
  assert.equal(got.meta.name, 'Fixture Script');
  // Town Square's rule: a character with no name, ability or team is left out,
  // so the seat that holds it in the file is empty once opened.
  assert.deepEqual(got.roles.map((r) => r.id), ['apothecary']);   // imp and baron are official: the page hands those in
});

// The wiki's own help (assets/grimoire-help.js): advice beside the ported
// rules, never part of them.
const H = require('../../assets/grimoire-help.js');
const base8 = { townsfolk: 5, outsider: 1, minion: 1, demon: 1 };
const seat = (id, team, more) => Object.assign({ role: { id: 'off-' + id, team, name: id }, reminders: [] }, more);
test('help: a Baron moves two Townsfolk to Outsiders', () => {
  const ws = H.setup(base8, [{ name: 'Baron', setup: true, ability: 'There are extra Outsiders in play. [+2 Outsiders]' }]);
  assert.deepEqual(ws.expected, [{ townsfolk: 3, outsider: 3, minion: 1, demon: 1 }]);
  assert.equal(ws.unsure, false);
  assert.ok(H.fits({ townsfolk: 3, outsider: 3, minion: 1, demon: 1 }, ws.expected));
  assert.ok(!H.fits(base8, ws.expected));
});
test('help: a setup character with no count is the Storyteller\'s call', () => {
  const ws = H.setup(base8, [{ name: 'Drunk', setup: true, ability: 'You do not know you are the Drunk.' }]);
  assert.deepEqual(ws.expected, [base8]);
  assert.equal(ws.unsure, true);
  assert.equal(ws.changed, false);
  assert.equal(ws.mods[0].choices, null);
});
test('help: "-1 or +1 Outsider" gives two rows, and a row below zero is dropped', () => {
  const gf = { name: 'Godfather', setup: true, ability: 'x [\u22121 or +1 Outsider]' };
  assert.deepEqual(H.setup(base8, [gf]).expected, [
    { townsfolk: 6, outsider: 0, minion: 1, demon: 1 }, { townsfolk: 4, outsider: 2, minion: 1, demon: 1 }]);
  assert.deepEqual(H.setup({ townsfolk: 5, outsider: 0, minion: 1, demon: 1 }, [gf]).expected,
    [{ townsfolk: 4, outsider: 1, minion: 1, demon: 1 }]);
  assert.equal(H.readBracket('1 Townsfolk is evil'), null);
});
test('help: the Empath counts living evil neighbours, past the dead', () => {
  const t = [seat('empath', 'townsfolk'), seat('imp', 'demon', { isDead: true }), seat('baron', 'minion'),
    seat('chef', 'townsfolk'), seat('monk', 'townsfolk')];
  let h = H.hint(t, 0);
  assert.equal(h.kind, 'empath');
  assert.deepEqual(h.seats.slice().sort(), [2, 4]);
  assert.equal(h.value, 1);
  t[1].isDead = false; t[4] = seat('poisoner', 'minion');
  assert.equal(H.hint(t, 0).value, 2);
  t[1] = seat('saint', 'outsider'); t[4] = seat('monk', 'townsfolk');
  assert.equal(H.hint(t, 0).value, 0);
  t[0].isDead = true;
  assert.equal(H.hint(t, 0), null);
});
test('help: the Chef counts each evil pair once, the closing pair included', () => {
  const t = [seat('imp', 'demon'), seat('chef', 'townsfolk'), seat('monk', 'townsfolk'), seat('baron', 'minion'), seat('poisoner', 'minion')];
  assert.equal(H.evilPairs(t), 2);            // 3-4 and 4-0
  assert.equal(H.hint(t, 1).value, 2);
  assert.equal(H.evilPairs([seat('imp', 'demon'), seat('baron', 'minion')]), 1);
});
test('help: the Undertaker is told the recorded execution, only when asked', () => {
  const t = [seat('undertaker', 'townsfolk'), seat('imp', 'demon'), seat('monk', 'townsfolk')];
  assert.equal(H.hint(t, 0), null);
  assert.equal(H.hint(t, 0, { asked: false, executed: { name: 'Bo', role: 'Imp' } }), null);
  const h = H.hint(t, 0, { asked: true, executed: { name: 'Bo', role: 'Imp' } });
  assert.equal(h.kind, 'undertaker');
  assert.deepEqual(h.executed, { name: 'Bo', role: 'Imp' });
  assert.equal(H.hint(t, 0, { asked: true, executed: null }).executed, null);
  t[0].isDead = true;
  assert.equal(H.hint(t, 0, { asked: true, executed: null }), null);
});
test('help: the Fortune Teller is told who reads as the Demon', () => {
  const t = [seat('fortuneteller', 'townsfolk'), seat('imp', 'demon'), seat('monk', 'townsfolk', { reminders: [{ name: 'Red herring' }] }),
    seat('recluse', 'outsider'), seat('chef', 'townsfolk')];
  const h = H.hint(t, 0);
  assert.equal(h.kind, 'fortuneteller');
  assert.deepEqual(h.seats, [1, 2]);
  assert.deepEqual(h.herring, [2]);
  assert.equal(h.differs[0].seat, 3);
});
test('help: who a character picks, from its owner or the short official list', () => {
  assert.deepEqual(H.pick({ id: 'off-poisoner', reminders: ['Poisoned'] }), { n: 1, reminder: 'Poisoned', until: 'dusk', prompt: '' });
  assert.equal(H.pick({ id: 'off-poisoner', reminders: [] }), null);
  assert.equal(H.pick({ id: 'poisoner', reminders: ['Poisoned'] }), null);     // a wiki page of that name is not the official one
  assert.deepEqual(H.pick({ id: 'apothecary', grimPick: { n: 2, reminder: 'Drunk' } }), { n: 2, reminder: 'Drunk', until: '', prompt: '' });
  assert.equal(H.picks({ id: 'a', grimPick: [{ n: 1, reminder: 'Drunk', until: 'dusk' }, { n: 2, reminder: 'Safe', prompt: 'Say hello' }] }).length, 2);
  // A reminder placed on night 1 "until dusk" is up as night 2 begins, not at the dawn between.
  const table = [{ reminders: [{ k: 1, name: 'Drunk', until: 'dusk', at: 2 }, { k: 2, name: 'Safe', until: 'dawn', at: 2 }, { k: 3, name: 'Note' }] }];
  assert.deepEqual(H.ending(table, 'dawn', 3), [{ seat: 0, k: 2 }]);
  assert.deepEqual(H.ending(table, 'dusk', 4), [{ seat: 0, k: 1 }]);
  assert.deepEqual(H.ending(table, 'dusk', 2), []);
  assert.equal(H.pick({ id: 'x', grimPick: { n: 9, reminder: 'Drunk' } }), null);
  assert.equal(H.pick({ id: 'off-chef', reminders: [] }), null);
});
test('help: a Recluse is noted, never counted, and a poisoned reader is flagged', () => {
  const t = [seat('empath', 'townsfolk', { reminders: [{ name: 'Poisoned' }] }), seat('recluse', 'outsider'), seat('monk', 'townsfolk'),
    seat('saint', 'outsider'), seat('mayor', 'townsfolk')];
  const h = H.hint(t, 0);
  assert.equal(h.value, 0);
  assert.equal(h.differs.length, 1);
  assert.equal(h.differs[0].seat, 1);
  assert.ok(h.impaired);
});
test('help: suggested bluffs are good, unheld, distinct, and keep a chosen slot', () => {
  const r = rng(7);
  const roles = ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => ({ id, team: 'townsfolk' }))
    .concat([{ id: 'o1', team: 'outsider' }, { id: 'o2', team: 'outsider' }, { id: 'm', team: 'minion' }, { id: 'x', team: 'demon' }]);
  const players = [{ role: roles[0] }, { role: roles[6] }, { role: roles[9] }, { role: null }];
  for (let k = 0; k < 100; k++) {
    const got = H.bluffs(roles, players, [null, roles[1], null], r);
    assert.equal(got[1], roles[1]);
    assert.equal(new Set(got.map((x) => x.id)).size, 3);
    for (const x of got) assert.ok(['townsfolk', 'outsider'].includes(x.team) && x.id !== 'a' && x.id !== 'o1');
    assert.ok(got.filter((x) => x.team === 'outsider').length <= 1);
  }
  assert.deepEqual(H.bluffs([roles[0]], players, [null, null, null], r), [null, null, null]);
});
test('script and collection pages both open in the Grimoire', () => {
  const P = require('../../assets/render-page.js');
  P.init(require('../../assets/render.js'));
  assert.match(P.renderScriptPage({ slug: 'moon-fall', name: 'Moonfall', characters: [] }, [], { linkRoot: '../' }), /href="\.\.\/grimoire\?s=moon-fall"/);
  assert.match(P.renderCollectionPage({ id: 'a-set', slug: 'A Set', displayName: 'A Set' }, [], { linkRoot: '../' }), /href="\.\.\/grimoire\?c=a-set"/);
});

test('the pulsing glow round a token animates opacity only, and stops for reduced motion', () => {
  const css = readFileSync(new URL('../../grimoire.html', import.meta.url), 'utf8');
  const frames = css.match(/@keyframes gm-halo \{((?:[^{}]*\{[^{}]*\})+)\s*\}/)[1];
  const moved = [...frames.matchAll(/([a-z-]+)\s*:/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(moved)], ['opacity']);
  // The glow is drawn on a pseudo-element, which `.gm-app *` does not match.
  const still = css.match(/@media \(prefers-reduced-motion: reduce\) \{\s*([^{]*)\{[^}]*animation: none !important/)[1];
  assert.ok(still.includes('.gm-app *::after'));
  // It lies over the token, so it must not take the token's taps.
  assert.match(css.match(/\.gm-seat \.gm-token::after \{([^}]*)\}/)[1], /pointer-events: none/);
});
