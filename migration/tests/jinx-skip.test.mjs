// node --test migration/tests/jinx-skip.test.mjs
// A character page loads the whole jinx index only when something on it needs
// it, never loses a jinx another page declares, and an unchanged /api/jinxes
// is answered without building the map.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './worker-fixture.mjs';

const JINX_SCAN = c => /'\$\.jinxes'/.test(c.sql);
const listKey = f => [...f.cache.keys()].find(k => k.includes('/jinx-targets.json'));

function seed(f) {
  f.insert('characters', 'host', { name: 'Host', team: 'minion', ability: 'a', jinxes: [{ slug: 'target', name: 'Target', text: 'MIRRORED RULE' }] });
  f.insert('characters', 'target', { name: 'Target', team: 'demon', ability: 'b' });
  f.insert('characters', 'plain', { name: 'Plain', team: 'townsfolk', ability: 'c' });
  f.insert('characters', 'relative', { name: 'Relative', team: 'townsfolk', ability: 'd', related: [{ type: 'char', slug: 'plain', name: 'Old name' }] });
}

// A second isolate of the same colo: its own memory, the first one's edge
// entries. `asked` is what it looked up at the edge.
async function isolate(from) {
  const f = await fixture();
  seed(f);
  if (from) for (const [k, v] of from.cache) if (k.startsWith('https://feed.internal/')) f.cache.set(k, v.clone());
  f.asked = [];
  const get = f.cache.get.bind(f.cache);
  f.cache.get = k => { f.asked.push(k); return get(k); };
  f.loaded = () => f.asked.some(k => k.includes('/jinx-index.json')) || f.calls.some(JINX_SCAN);
  f.page = async slug => { const h = await (await f.request('/c/test-set/' + slug)).text(); await f.settle(); return h; };
  return f;
}

test('a page nothing points at never loads the jinx index; every other page still does', async () => {
  const first = await isolate();
  const whole = {};
  for (const s of ['plain', 'host', 'target', 'relative']) whole[s] = await first.page(s);
  assert.ok(listKey(first), 'the short list is stored with the index');

  for (const s of Object.keys(whole)) {
    const f = await isolate(first);
    assert.equal(await f.page(s), whole[s], s + ' reads the same either way');
    assert.equal(f.loaded(), s !== 'plain', s + (s === 'plain' ? ' must not load the index' : ' needs the index'));
    await f.finish();
  }
  assert.match(whole.target, /MIRRORED RULE/);
  await first.finish();
});

test('a missing or unreadable short list means the whole index, and is written again', async () => {
  const first = await isolate();
  await first.page('plain');
  const key = listKey(first);
  for (const broken of [null, 'not json', '{"a":1}', 'null', '["tar']) {
    const f = await isolate(first);
    if (broken === null) f.cache.delete(key); else f.cache.set(key, new Response(broken));
    assert.match(await f.page('target'), /MIRRORED RULE/, 'with ' + broken);
    assert.deepEqual(await f.cache.get(key).clone().json(), ['target'], 'written again after ' + broken);
    await f.finish();
  }
  await first.finish();
});

test('a page drawn while the jinxes cannot be read is not kept, and writes no list', async () => {
  const f = await isolate();
  f.state.intercept = ({ sql, value }) => {
    if (/'\$\.jinxes'/.test(sql)) throw new Error('D1 down');
    return value;
  };
  await f.page('target');
  assert.equal(listKey(f), undefined);
  assert.ok(![...f.cache.keys()].some(k => k.startsWith('https://ssr.internal')), 'not in the shared cache');
  f.state.intercept = null;
  assert.match(await f.page('target'), /MIRRORED RULE/);
  await f.finish();
});

test('a jinx added, renamed or removed elsewhere shows on the next view', async () => {
  const f = await isolate();
  const save = async (slug, d) => {
    f.db.prepare('UPDATE characters SET data=? WHERE slug=?').run(JSON.stringify(d), slug);
    await f.hooks.bumpContentVersion(f.env, 'character');
  };
  const plainRow = { name: 'Plain', team: 'townsfolk', ability: 'c' };
  await f.page('host');                                  // the index is in this isolate
  assert.doesNotMatch(await f.page('plain'), /NEW RULE/);
  await save('relative', { name: 'Relative', team: 'townsfolk', ability: 'd', jinxes: [{ slug: 'plain', name: 'Plain', text: 'NEW RULE' }] });
  assert.match(await f.page('plain'), /NEW RULE/, 'added');
  await save('plain', { ...plainRow, name: 'Plainer' });
  assert.match(await f.page('plain'), /NEW RULE/, 'target renamed');
  await save('relative', { name: 'Relative', team: 'townsfolk', ability: 'd' });
  assert.doesNotMatch(await f.page('plain'), /NEW RULE/, 'removed');
  await f.finish();
});

test('/api/jinxes answers an unchanged copy without loading the index', async () => {
  const first = await isolate();
  const res = await first.request('/api/jinxes');
  const etag = res.headers.get('ETag');
  assert.ok(etag);
  assert.equal((await res.json()).edges.length, 1);
  await first.settle();

  const f = await isolate(first);
  const same = await f.request('/api/jinxes', { headers: { 'If-None-Match': etag } });
  assert.equal(same.status, 304);
  assert.equal(same.headers.get('ETag'), etag);
  assert.equal(f.loaded(), false);
  await f.hooks.bumpContentVersion(f.env, 'character');
  assert.equal((await f.request('/api/jinxes', { headers: { 'If-None-Match': etag } })).status, 200, 'an edit ends it');
  await f.finish();
  await first.finish();
});
