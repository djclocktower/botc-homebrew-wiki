import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const Classify = require('../../assets/classify.js');

const full = {
  name: 'Seer', art: 'art/seer.png', ability: 'Each night, choose a player.', tags: 'Information',
  lede: 'The Seer sees things.', summaryBullets: ['Learns a player.'], howToRun: ['Wake the Seer.'],
  examples: ['Alice chooses Bob.']
};

test('classify: a written almanac is Standard', () => {
  assert.deepEqual(Classify.missingBits(full), []);
  assert.equal(Classify.isPartial(full), false);
});

test('classify: placeholder text does not get a page out of Partial', () => {
  for (const v of ['TBD', '.', '...', 'lorem ipsum dolor sit amet', 'placeholder', 'x', 'N/A', 'Coming soon!', 'WIP', '?']) {
    assert.deepEqual(Classify.missingBits({ ...full, examples: [v] }), ['an example'], v);
    assert.deepEqual(Classify.missingBits({ ...full, lede: v }), ['a flavour line'], v);
  }
  // One real line among placeholders is enough.
  assert.deepEqual(Classify.missingBits({ ...full, howToRun: ['TBD', 'Wake them.'] }), []);
  // Publishing is not affected.
  assert.equal(Classify.canPublish({ ...full, lede: 'TBD' }), true);
});
