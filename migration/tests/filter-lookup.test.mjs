// Run with Node 22.13+ / 24: node --test migration/tests/filter-lookup.test.mjs
// The All Characters filter on a long list: working out a character's source
// must not go through every collection, and the SAO sort must rank a row once,
// not once per comparison. Both count the reads, never the time.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const Sao = require('../../assets/sao.js');
const CF = require('../../assets/char-filters.js');
CF.init({ Classify: require('../../assets/classify.js'), splitCreators: s => [s], saoSort: Sao.saoSort });

// The same numbers every run.
let seed = 11;
const rnd = n => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
const some = (n, f) => Array.from({ length: n }, f);

test('a source is looked up, not searched for in every collection', () => {
  let reads = 0;
  const counted = a => new Proxy(a, { get(t, k) { if (/^\d+$/.test(String(k))) reads++; return Reflect.get(t, k); } });
  const colls = some(70, (_, i) => ({ match: counted(['set' + i]), include: counted(['x' + i, 'y' + i]), exclude: counted(['z' + i]) }));
  const sourceOf = CF.makeSourceOf(colls, []);
  const building = reads;
  assert.ok(building <= 70 * 4 * 2, 'each list is read once to build the lookup, read ' + building);
  for (let i = 0; i < 500; i++) sourceOf({ slug: 'c' + i, appearsIn: 'Nowhere' });
  assert.equal(sourceOf({ slug: 'y69' }), 'collection');
  assert.equal(reads, building, 'asking about a character reads no collection');
});

test('the lookup answers as the membership rule does, for any set of collections', () => {
  const slugs = some(60, (_, i) => 'c' + i), sets = ['', 'Odyssey', 'ODYSSEY!', 'Fall of Rome', 'constructor'];
  for (let round = 0; round < 60; round++) {
    const maybe = (n, f) => rnd(5) ? some(rnd(n), f) : undefined;
    const colls = some(rnd(8), () => ({ standalone: rnd(9) === 0,
      match: maybe(3, () => CF.norm(sets[rnd(5)])), include: maybe(20, () => slugs[rnd(60)]), exclude: maybe(30, () => slugs[rnd(60)]) }));
    const roster = some(10, () => slugs[rnd(60)]);
    const sourceOf = CF.makeSourceOf(colls, [{ characters: roster }]);
    for (const slug of slugs) {
      const c = { slug, appearsIn: sets[rnd(5)] };
      const want = colls.some(k => !k.standalone && CF.inCollection(c, k)) ? 'collection' : roster.includes(slug) ? 'script' : null;
      assert.equal(sourceOf(c), want);
      assert.equal(sourceOf({ ...c, official: true }), 'official');
    }
  }
});

test('nothing is remembered about a row: a changed row, or a new list of collections, gets a new answer', () => {
  const c = { slug: 'a', appearsIn: 'Odyssey' };
  assert.equal(CF.makeSourceOf([], [])(c), null);
  const sourceOf = CF.makeSourceOf([{ match: ['odyssey'] }], []);
  assert.equal(sourceOf(c), 'collection');
  c.appearsIn = '';
  assert.equal(sourceOf(c), null);
});

test('the SAO sort ranks each row once, in exactly the order saoCompare gives', () => {
  const openings = ['Each night, ', 'Each night*, ', 'You ', 'If the Demon ', 'Anything. ', ''];
  let reads = 0;
  const rows = some(800, () => {
    const ability = rnd(20) ? openings[rnd(6)] + 'x'.repeat(rnd(4)) : undefined;
    // Few names, so many rows tie outright and must keep the order they came in.
    return { team: 'demon', name: rnd(20) ? ['Imp', 'imp', 'Émi', 'Zed'][rnd(4)] : undefined, get ability() { reads++; return ability; } };
  });
  for (const dir of ['asc', 'desc']) {
    const flip = dir === 'desc' ? -1 : 1;
    const want = rows.slice().sort((a, b) => flip * Sao.saoCompare(a, b));
    reads = 0;
    const got = CF.applyState(rows, { ...CF.blankState(CF.config()), sort: 'sao', dir }, {});
    assert.ok(reads <= rows.length * 3, 'an ability was read ' + reads / rows.length + ' times a row');
    assert.ok(got.length === want.length && got.every((c, i) => c === want[i]));
  }
});
