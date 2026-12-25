// A save that changes nothing in a feed must not make every reader download it
// again: the ETag names the body, not only the version.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './worker-fixture.mjs';

const char = { name: 'Warden', team: 'townsfolk', ability: 'You start knowing a player.', art: 'art/warden.png' };
const FEEDS = ['/characters.json?fields=grid', '/characters.json?fields=card', '/characters.json', '/collections.json?fields=browse'];
const ask = (f, path, etag) => f.request(path, etag ? { headers: { 'If-None-Match': etag } } : {});

test('a new version with the same feed is a 304, and a changed feed is not', async t => {
  const f = await fixture(); t.after(() => f.finish());
  f.insert('characters', 'warden', char);
  f.insert('collections', 'Set', { id: 'set', displayName: 'Set', include: ['warden'], synopsis: 'One.' });
  const tags = {};
  for (const path of FEEDS) tags[path] = (await ask(f, path)).headers.get('ETag');
  for (const path of FEEDS) assert.equal((await ask(f, path, tags[path])).headers.get('ETag'), tags[path]);

  // A draft, and words no browse feed carries.
  f.insert('characters', 'secret', { ...char, name: 'Secret' }, 'draft');
  f.db.exec("UPDATE collections SET data=json_set(data,'$.synopsis','Two.')");
  await f.hooks.bumpContentVersion(f.env);
  for (const path of FEEDS) {
    const res = await ask(f, path, tags[path]), tag = res.headers.get('ETag');
    assert.equal(res.status, 304, path);
    assert.notEqual(tag, tags[path], 'the answer names the new version, which matches at once next time');
    assert.equal(res.headers.get('Cache-Control'), 'private, max-age=0, must-revalidate');
    assert.equal((await ask(f, path, tag)).status, 304);
    tags[path] = tag;
  }

  // Lent by the collection: the character itself was not saved.
  f.db.exec("UPDATE collections SET data=json_set(data,'$.curata',json('true'))");
  await f.hooks.bumpContentVersion(f.env);
  for (const path of FEEDS) {
    const res = await ask(f, path, tags[path]);
    assert.equal(res.status, 200, path);
    assert.match(JSON.stringify(await res.json()), /"curata":true/);
  }
  // A tag from another feed, another format or nowhere is no match.
  for (const tag of [tags[FEEDS[0]].replace(/-f\d+/, '-f1'), tags[FEEDS[1]], 'W/"characters-grid-v1-f7"', 'x']) {
    assert.equal((await ask(f, FEEDS[0], tag)).status, 200, tag);
  }
});

test('a 304 after a save loads no stored body, and reads no page', async t => {
  const a = await fixture();
  a.insert('characters', 'warden', char);
  const tag = (await ask(a, FEEDS[0])).headers.get('ETag');
  await a.hooks.bumpContentVersion(a.env); await ask(a, FEEDS[0]); await a.settle();
  const stored = [...a.cache], version = a.db.prepare("SELECT key,value FROM settings").all();
  await a.finish();
  // Another isolate in the same place: nothing in memory, the copy at the edge.
  const b = await fixture(); t.after(() => b.finish());
  for (const row of version) b.db.prepare('INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)').run(row.key, row.value);
  for (const [key, res] of stored) b.cache.set(key, { clone: () => ({ headers: res.headers, body: null,
    text() { throw new Error('the stored body was loaded'); } }) });
  const res = await ask(b, FEEDS[0], tag);
  assert.equal(res.status, 304);
  assert.ok(!b.calls.some(c => /FROM (characters|collections)/.test(c.sql)), 'and no table was read');
});

test('a degraded feed has no ETag', async t => {
  const f = await fixture(); t.after(() => f.finish());
  f.insert('characters', 'warden', char);
  f.state.intercept = ({ sql, value }) => { if (/FROM collections/.test(sql)) throw new Error('D1 is down'); return value; };
  const res = await ask(f, FEEDS[0], 'W/"characters-grid-v1-h0123456789abcdef-f8"');
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('ETag'), null);
  assert.equal(res.headers.get('Cache-Control'), 'no-store');
});
