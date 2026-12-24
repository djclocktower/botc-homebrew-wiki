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

test('classify: invisible characters are not text, in the almanac or the publish bar', () => {
  for (const v of ['\u3164', '\u3164\u3164\u3164', '\u200b\u200b', '\u200d \u2060', '\u2800\u2800', '\ufeff', '\u00ad', '\uffa0', '\u115f\u1160', '\u{e0020}\u{e0041}', '\u2003 \u00a0']) {
    const label = JSON.stringify(v) + ' ' + v.codePointAt(0).toString(16);
    assert.deepEqual(Classify.missingBits({ ...full, lede: v, summaryBullets: [v], howToRun: [v, v], examples: [v], tags: v }),
      ['tags', 'a flavour line', 'a summary', 'how to run', 'an example'], label);
    assert.deepEqual(Classify.missingForPublish({ ...full, name: v, ability: v }), ['a name', 'an ability'], label);
    // Still a character, so still Partial rather than finished.
    assert.equal(Classify.isPartial({ ...full, ability: v }), true, label);
    assert.equal(Classify.classifyPage({ ...full, name: v, ability: v }, 'character'), 'partial', label);
  }
  // Hidden characters do not disguise a placeholder.
  assert.deepEqual(Classify.missingBits({ ...full, lede: 'T\u200bBD' }), ['a flavour line']);
  // Real text that needs a joiner, a selector or a mark is still text.
  for (const v of ['می\u200cخواهم بدانم', '太一', '\u2602\ufe0f', '?', '\u{1f468}\u200d\u{1f469}']) {
    assert.deepEqual(Classify.missingForPublish({ ...full, name: v, ability: v }), [], v);
  }
  assert.deepEqual(Classify.missingBits({ ...full, lede: 'می\u200cخواهم بدانم' }), []);
  // Collections and scripts have no ability and are never Partial.
  assert.equal(Classify.isPartial({ name: 'A set' }), false);
});
