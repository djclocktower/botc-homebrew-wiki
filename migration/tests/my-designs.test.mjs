import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './worker-fixture.mjs';

/* Fancy Scripts designs kept on the account (/api/my-designs): saving,
   privacy, the copy kept when another device saved in between, the limit,
   what a stored design may carry, and that they go with the account. */

const as = id => (id ? { Cookie: 'botc_session=user-' + id } : {});
const post = (f, id, body) => f.request('/api/my-designs', {
  method: 'POST', headers: { ...as(id), 'Content-Type': 'application/json', 'X-Tool-Owner': String(id) }, body: JSON.stringify(body)
});
const list = async (f, id) => (await (await f.request('/api/my-designs', { headers: as(id) })).json());
const design = (extra) => ({ v: 2, app: 'fancyscripts', options: { jinxText: true }, assets: {}, fonts: {}, script: ['imp'], ...extra });

async function setup() {
  const f = await fixture();
  const store = new Map();
  f.store = store;
  let version = 0;
  f.env.ART = {
    async get(k) { const v = store.get(k); return v ? { etag: v.etag, customMetadata: v.meta, async json() { return JSON.parse(v.body); }, async text() { return v.body; } } : null; },
    async put(k, body, o) {
      const prev = store.get(k), condition = o.onlyIf;
      if (condition && (condition.etagDoesNotMatch === '*' ? prev : !prev || prev.etag !== condition.etagMatches)) return null;
      const value = { body, etag: String(++version), meta: o.customMetadata };
      store.set(k, value);
      return value;
    },
    async delete(k) { for (const x of [].concat(k)) store.delete(x); },
    async list({ prefix }) {
      return { objects: [...store].filter(([k]) => k.startsWith(prefix)).map(([key, v]) => ({ key, size: v.body.length, customMetadata: v.meta })) };
    },
  };
  for (const id of [1, 2]) {
    f.db.prepare("INSERT INTO users(id,username,password_hash) VALUES(?,?,'')").run(id, 'user-' + id);
    f.state.sessions.set('sess:user-' + id, { userId: id, username: 'user-' + id });
  }
  return f;
}

test('a design saves to the account, opens again, and stays private', async t => {
  const f = await setup();
  t.after(() => f.finish());
  assert.equal((await f.request('/api/my-designs')).status, 401);
  assert.equal((await post(f, 0, { key: 'name:Night', design: design() })).status, 401);
  assert.equal((await post(f, 1, { key: 'name:Night', design: { options: {} } })).status, 400);

  let r = await post(f, 1, { key: 'name:Nuit étoilée 夜', name: 'Nuit étoilée 夜', design: design() });
  assert.equal(r.status, 200);
  const saved = await r.json();
  assert.equal(saved.copy, '');
  const mine = await list(f, 1);
  assert.equal(mine.owner, 1);
  assert.deepEqual(mine.designs.map(d => [d.key, d.name, d.at]), [['name:Nuit étoilée 夜', 'Nuit étoilée 夜', saved.at]]);
  assert.deepEqual((await list(f, 2)).designs, [], 'one account never sees another\'s designs');

  r = await f.request('/api/my-designs?key=' + encodeURIComponent('name:Nuit étoilée 夜'), { headers: as(1) });
  const back = await r.json();
  assert.deepEqual(back.design.script, ['imp'], 'the script comes back with the design');
  assert.equal(back.at, saved.at);
  assert.equal((await f.request('/api/my-designs?key=' + encodeURIComponent('name:Nuit étoilée 夜'), { headers: as(2) })).status, 404);

  // an ordinary save on the stamp it was given replaces the design
  r = await post(f, 1, { key: 'name:Nuit étoilée 夜', name: 'Nuit', base: saved.at, design: design({ options: { jinxText: false } }) });
  assert.equal((await r.json()).copy, '');
  assert.equal((await list(f, 1)).designs.length, 1);

  r = await post(f, 1, { remove: 'name:Nuit étoilée 夜' });
  assert.equal(r.status, 200);
  assert.deepEqual((await list(f, 1)).designs, []);
});

test('a save from a browser that missed another device\'s save is kept as a copy', async t => {
  const f = await setup();
  t.after(() => f.finish());
  const first = await (await post(f, 1, { key: 'wiki:night', name: 'Night', design: design() })).json();
  await new Promise(r => setTimeout(r, 3));
  const second = await (await post(f, 1, { key: 'wiki:night', name: 'Night', base: first.at, design: design({ options: { a: 2 } }) })).json();
  // a stale tab, still on the first stamp: it takes the design's place, and what was there is kept
  await new Promise(r => setTimeout(r, 3));
  const stale = await (await post(f, 1, { key: 'wiki:night', name: 'Night', base: first.at, design: design({ options: { a: 3 } }) })).json();
  assert.equal(stale.copy, 'Night (copy)');
  const all = (await list(f, 1)).designs;
  assert.equal(all.length, 2, 'both versions are kept');
  const main = await (await f.request('/api/my-designs?key=wiki%3Anight', { headers: as(1) })).json();
  assert.equal(main.design.options.a, 3);
  assert.equal(main.at, stale.at);
  const copy = all.find(d => d.key !== 'wiki:night');
  assert.equal(copy.name, 'Night (copy)');
  assert.equal(copy.at, second.at);
  const kept = await (await f.request('/api/my-designs?key=' + encodeURIComponent(copy.key), { headers: as(1) })).json();
  assert.equal(kept.design.options.a, 2, 'the other device\'s save was not lost');
});

test('twenty-five designs is the limit, and a stored design carries only plain uploads', async t => {
  const f = await setup();
  t.after(() => f.finish());
  for (let i = 0; i < 25; i++) assert.equal((await post(f, 1, { key: 'name:s' + i, name: 's' + i, design: design() })).status, 200);
  const r = await post(f, 1, { key: 'name:one-more', name: 'x', design: design() });
  assert.equal(r.status, 409);
  assert.equal((await r.json()).full, true);
  // one already there can still be saved again
  const at = (await list(f, 1)).designs.find(d => d.key === 'name:s3').at;
  assert.equal((await post(f, 1, { key: 'name:s3', name: 's3', base: at, design: design() })).status, 200);

  await post(f, 2, { key: 'name:x', name: 'x', design: design({
    assets: { a1: 'data:image/png;base64,AAAA', bad: 'https://example.com/x.png', 'b"x': 'data:image/png;base64,AAAA' },
    fonts: { Good: 'data:font/ttf;base64,AAAA', 'Bad}': 'data:font/ttf;base64,AAAA', Evil: 'data:font/ttf;base64,AA") } body { x: url("' }
  }) });
  const d = (await (await f.request('/api/my-designs?key=name%3Ax', { headers: as(2) })).json()).design;
  assert.deepEqual(Object.keys(d.assets), ['a1']);
  assert.deepEqual(Object.keys(d.fonts), ['Good']);
});

test('deleting the account deletes its designs', async t => {
  const f = await setup();
  t.after(() => f.finish());
  f.db.prepare("UPDATE users SET password_hash='' WHERE id=1").run();
  await post(f, 1, { key: 'name:mine', name: 'mine', design: design() });
  await post(f, 2, { key: 'name:theirs', name: 'theirs', design: design() });
  const r = await f.request('/api/account/delete', {
    method: 'POST', headers: { ...as(1), 'Content-Type': 'application/json' }, body: JSON.stringify({ confirm: 'user-1' })
  });
  assert.equal(r.status, 200, await r.clone().text());
  assert.equal([...f.store.keys()].filter(k => k.startsWith('fancy-mine/1/')).length, 0);
  assert.equal([...f.store.keys()].filter(k => k.startsWith('fancy-mine/2/')).length, 1);
});

test('overlapping writes with one base preserve both versions', async t => {
  const f = await setup();
  t.after(() => f.finish());
  const key = 'wiki:race';
  const save = async (value, base) => (await post(f, 1, { key, base, design: design({ options: { value } }) })).json();
  const { at } = await save(0);
  const put = f.env.ART.put;
  let release, count = 0;
  const ready = new Promise(resolve => { release = resolve; });
  f.env.ART.put = async (...args) => {
    if (++count === 2) release();
    await ready;
    return put(...args);
  };
  const results = await Promise.all([save(1, at), save(2, at)]);
  assert.equal(results.filter(x => x.copy).length, 1);
  assert.deepEqual([...f.store.values()].map(x => JSON.parse(x.body).options.value).sort(), [1, 2]);
});

test('a failed backup never replaces the current design', async t => {
  const f = await setup();
  t.after(() => f.finish());
  const key = 'wiki:stored';
  const original = await (await post(f, 1, { key, design: design() })).json();
  const put = f.env.ART.put;
  f.env.ART.put = async (k, body, opts) => opts.onlyIf.etagDoesNotMatch ? null : put(k, body, opts);
  const res = await post(f, 1, { key, base: 'stale', design: design({ script: ['soldier'] }) });
  assert.equal(res.status, 409);
  const kept = await (await f.request('/api/my-designs?key=wiki:stored', { headers: as(1) })).json();
  assert.equal(kept.at, original.at);
  assert.deepEqual(kept.design.script, ['imp']);
});

test('a long name full of emoji saves, whole characters only', async t => {
  const f = await setup();
  t.after(() => f.finish());
  const long = 'a' + '\u{1F383}'.repeat(80);           // 161 units: both cuts land inside a pair
  let r = await post(f, 1, { key: 'name:' + long, name: long, design: design() });
  assert.equal(r.status, 200);
  const { at } = await r.json();
  let d = (await list(f, 1)).designs[0];
  assert.ok(d.name.isWellFormed() && d.key.isWellFormed());
  assert.ok(d.name.length <= 60 && d.key.length <= 120);
  // found again by the key it was sent under, or by the one it was stored under
  for (const k of ['name:' + long, d.key]) {
    assert.equal((await f.request('/api/my-designs?key=' + encodeURIComponent(k), { headers: as(1) })).status, 200);
  }
  // a stale save makes a copy, whose key and name are cut again
  r = await post(f, 1, { key: 'name:' + long, name: long, base: 'stale' + at, design: design({ options: { a: 1 } }) });
  assert.equal(r.status, 200);
  assert.match((await r.json()).copy, / \(copy\)$/);
  assert.ok((await list(f, 1)).designs.every(x => x.key.isWellFormed() && x.name.isWellFormed()));
  // half an emoji, as a browser that cut it badly sends
  assert.equal((await post(f, 1, { key: 'name:x\ud83c', name: 'x\ud83c', design: design() })).status, 200);
  assert.equal((await post(f, 1, { remove: 'name:x\ud83c' })).status, 200);
});

test('a design that cannot be read is not reported as missing', async t => {
  const f = await setup();
  t.after(() => f.finish());
  await post(f, 1, { key: 'wiki:a', design: design() });
  f.env.ART.get = async () => { throw new Error('R2 down'); };
  assert.equal((await f.request('/api/my-designs?key=wiki:a', { headers: as(1) })).status, 503);
});
