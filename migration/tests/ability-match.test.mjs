// Grimoire Forge's "Similar Characters" panel (assets/ability-match.js): the matching, against
// the official roster and the committed character backup.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';

const require = createRequire(import.meta.url);
const { build, buildAsync, CLOSE } = require('../../assets/ability-match.js');
const file = p => JSON.parse(readFileSync(new URL('../../' + p, import.meta.url), 'utf8'));
const officials = file('assets/roles.json').filter(r => r.ability).map(r => ({ slug: 'off-' + r.id, name: r.name, ability: r.ability }));
const index = build(officials.concat(file('characters.json')));

// Reworded by hand, none of them used to set the numbers in the file.
const REWORDED = {
  investigator: 'You start knowing that 1 of 2 players is a specific Minion.',
  butler: "Each night, pick a player who isn't you: tomorrow, you can only vote if they are voting as well.",
  baron: 'There are two extra Outsiders in play. [+2 Outsiders]',
  clockmaker: 'You start knowing how many steps there are between the Demon and its closest Minion.',
  oracle: 'Each night*, you learn how many of the dead players are evil.',
  juggler: "On your first day, publicly guess up to five players' characters. That night, you learn how many you got right.",
  witch: 'Each night, pick a player: if they nominate tomorrow, they die. If only 3 players live, you lose this ability.',
  vortox: 'Each night*, choose a player to kill. Townsfolk abilities give false information. Each day, if no one is executed, evil wins.',
  sailor: 'Each night, pick a living player: either you or they are drunk until dusk. You cannot die.',
  innkeeper: "Each night*, pick 2 players: they can't die tonight, but one of them is drunk until dusk.",
  courtier: 'Once per game, at night, pick a character: they are drunk for three nights and three days.',
  fool: 'The first time you die, you do not.',
  pacifist: 'Good players who are executed might not die.'
};

test('a reworded ability still finds the character it came from', () => {
  for (const [id, text] of Object.entries(REWORDED)) {
    const hits = index.find(text).map(h => h.row.slug);
    assert.ok(hits.includes('off-' + id), id + ' not among ' + hits.join(', '));
  }
});

test('the same ability is the same whatever the punctuation, and whoever it names', () => {
  const ix = build([
    { slug: 'a', name: 'The Phantom', ability: "Each night*, choose a player: they die. If you kill yourself this way, a Minion becomes the Phantom." },
    { slug: 'b', name: 'Dreamer', ability: 'Each night, choose a player: you learn 1 good & 1 evil character.' }
  ]);
  const imp = ix.find('Each night, choose a player; they die. If you kill yourself this way, a Minion becomes the Imp', { name: 'Imp' })[0];
  assert.equal(imp.row.slug, 'a');
  assert.equal(imp.same, true);
  // "To kill" is the same idea in other words: close, and below the same words.
  const order = build([
    { slug: 'close', name: 'Phantom', ability: 'Each night*, choose a player to kill.' },
    { slug: 'same', name: 'Santa', ability: 'Each night*, choose a player: they die.' }
  ]).find('Each night*, choose a player: they die.').map(h => [h.row.slug, h.same]);
  assert.deepEqual(order, [['same', true], ['close', false]]);
  assert.equal(ix.find('each night choose a player, you learn 1 good and 1 evil character')[0].same, true);
  const three = ix.find('Each night, choose a player: you learn 2 good & 1 evil character.')[0];
  assert.equal(three.same, false, 'a different number is a different rule');
  assert.ok(three.score >= CLOSE);
});

test('a list is short and sorted, and the same built in slices', async () => {
  const imp = officials.find(r => r.slug === 'off-imp');
  assert.equal(index.find(imp.ability, { name: 'Imp' })[0].row.slug, 'off-imp');
  const rest = index.find(imp.ability, { name: 'Imp' });
  assert.ok(rest.length <= 6);
  const sliced = await buildAsync(officials.concat(file('characters.json')));
  assert.deepEqual(sliced.find(imp.ability, { name: 'Imp' }), rest);
  assert.deepEqual(rest.map(h => h.score), rest.map(h => h.score).sort((a, b) => b - a));
});

test('nothing to go on finds nothing, and odd input does not throw', () => {
  for (const s of ['', '   ', 'the', '*', 'qwertyuiop zxcvb', null]) assert.deepEqual(index.find(s), []);
  assert.doesNotThrow(() => index.find('constructor __proto__ toString', { name: '???' }));
  assert.deepEqual(build([]).find('Each night, choose a player.'), []);
  assert.equal(build([{ slug: 'x', name: 'X' }]).size, 0);
});
