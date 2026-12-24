// A read shared between requests dies with the request that started it: on
// Cloudflare, awaiting it from another request throws. Node has no such rule,
// so a dead read is stood in for by a rejected promise left in the map.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fixture } from './worker-fixture.mjs';

const dead = () => {
  const p = Promise.reject(new Error('This promise was created by a request that has since ended, so it can never settle.'));
  p.catch(() => {});
  return p;
};
const char = { name: 'Warden', team: 'townsfolk', ability: 'You start knowing a player.', art: 'art/warden.png' };

test('requests at the same moment share one read', async () => {
  const f = await fixture();
  const map = new Map(); let reads = 0;
  const start = async () => { reads++; await new Promise(r => setTimeout(r, 5)); return 'value'; };
  const got = await Promise.all([1, 2, 3].map(() => f.hooks.shareRead(map, 'k', start)));
  assert.deepEqual(got, ['value', 'value', 'value']);
  assert.equal(reads, 1);
  assert.equal(map.size, 0);
  await f.finish();
});

test('a dead shared read is dropped and read again, once for everyone waiting', async () => {
  const f = await fixture();
  const map = new Map([['k', dead()]]); let reads = 0;
  const start = async () => { reads++; await new Promise(r => setTimeout(r, 5)); return 'value'; };
  const got = await Promise.all([1, 2, 3].map(() => f.hooks.shareRead(map, 'k', start)));
  assert.deepEqual(got, ['value', 'value', 'value']);
  assert.equal(reads, 1);
  assert.equal(map.size, 0);
  await f.finish();
});

test('a read that really fails still fails, and is not kept', async () => {
  const f = await fixture();
  const map = new Map();
  const fail = async () => { throw new Error('D1 is down'); };
  const got = await Promise.allSettled([1, 2, 3, 4].map(() => f.hooks.shareRead(map, 'k', fail)));
  assert.ok(got.every(r => r.status === 'rejected' && /D1 is down/.test(r.reason.message)));
  assert.equal(map.size, 0);
  assert.equal(await f.hooks.shareRead(map, 'k', async () => 'back'), 'back');
  await f.finish();
});

test('pages and lists still answer after a reader left in the middle of a shared read', async () => {
  const f = await fixture();
  f.insert('characters', 'warden', char);
  f.db.exec("INSERT INTO users(id,username,password_hash) VALUES(1,'someone','x')");
  f.state.sessions.set('sess:t', { userId: 1, username: 'someone' });
  const { pendingReads } = f.hooks;
  for (const path of ['/c/test-set/warden', '/scripts.json', '/characters.json?fields=grid', '/api/favorites']) {
    pendingReads.version.set('v', dead());
    pendingReads.schema.set('schema', dead());
    const res = await f.request(path, { headers: { Cookie: 'botc_session=t' } });
    assert.equal(res.status, 200, path);
    await f.settle();
    await f.hooks.bumpContentVersion(f.env, 'character');
  }
  await f.finish();
});

test('no other promise is shared between requests', async () => {
  const src = await readFile(new URL('../../worker/worker.js', import.meta.url), 'utf8');
  const maps = [...src.matchAll(/^const (_\w+Pending) = new Map\(\)/gm)].map(m => m[1]);
  assert.ok(maps.length >= 11);
  for (const m of maps) assert.ok(!new RegExp(m + '\\.(get|set)\\(').test(src), m + ' is used without shareRead()');
  assert.doesNotMatch(src, /^let _\w+ = null;[^\n]*promise/im);
});
