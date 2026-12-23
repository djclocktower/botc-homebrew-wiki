import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './worker-fixture.mjs';

/* A Fancy Scripts design saved with its script or collection
   (/api/fancy-design): who may save it, who may read it, and that a
   draft's design stays as hidden as the draft. */

const post = (f, id, body) => f.request('/api/fancy-design', {
  method: 'POST',
  headers: { ...(id ? { Cookie: 'botc_session=user-' + id } : {}), 'Content-Type': 'application/json', 'X-Tool-Owner': String(id) },
  body: JSON.stringify(body)
});
const get = (f, id, q) => f.request('/api/fancy-design?' + q, id ? { headers: { Cookie: 'botc_session=user-' + id } } : {});
const design = { v: 2, app: 'fancyscripts', options: { jinxText: true }, assets: {}, fonts: {}, script: ['imp'] };

test('a script\'s owner saves its Fancy Scripts design, readers get it, others cannot save', async t => {
  const f = await fixture();
  t.after(() => f.finish());
  const store = new Map();
  f.env.ART = {
    async get(k) { const v = store.get(k); return v ? { customMetadata: v.meta, async json() { return JSON.parse(v.body); } } : null; },
    async put(k, body, o) { store.set(k, { body, meta: (o && o.customMetadata) || {} }); },
    async delete(k) { store.delete(k); },
  };
  for (const id of [1, 2]) {
    f.db.prepare("INSERT INTO users(id,username,password_hash) VALUES(?,?,'')").run(id, 'user-' + id);
    f.state.sessions.set('sess:user-' + id, { userId: id, username: 'user-' + id });
  }
  f.insert('scripts', 'night-set', { slug: 'night-set', name: 'Night Set', author: 'x', characters: ['off-imp'] });
  f.db.prepare('UPDATE scripts SET owner_id=1 WHERE slug=?').run('night-set');

  let r = await get(f, 0, 'type=script&slug=night-set');
  assert.equal(r.status, 200);
  const none = await r.json();
  assert.match(none.sig, /^[a-z0-9]+$/, 'which version of the script a drawing is of');
  delete none.sig;
  assert.deepEqual(none, { design: null, savedAt: '', canSave: false });

  assert.equal((await post(f, 0, { type: 'script', slug: 'night-set', design })).status, 401);
  assert.equal((await post(f, 2, { type: 'script', slug: 'night-set', design })).status, 403);
  assert.equal((await post(f, 1, { type: 'script', slug: 'night-set', design: { options: {} } })).status, 400);
  r = await post(f, 1, { type: 'script', slug: 'night-set', design });
  assert.equal(r.status, 200);

  r = await get(f, 2, 'type=script&slug=night-set');
  const back = await r.json();
  assert.equal(back.canSave, false);
  assert.deepEqual(back.design.options, { jinxText: true });
  assert.equal(back.design.script, undefined, 'the roster comes from the page, not the design');
  assert.equal((await (await get(f, 1, 'type=script&slug=night-set')).json()).canSave, true);

  // a draft's design is the draft's: a 404 to everyone who cannot edit it
  f.db.prepare("UPDATE scripts SET status='draft' WHERE slug=?").run('night-set');
  assert.equal((await get(f, 2, 'type=script&slug=night-set')).status, 404);
  assert.equal((await get(f, 1, 'type=script&slug=night-set')).status, 200);

  r = await post(f, 1, { type: 'script', slug: 'night-set', remove: true });
  assert.equal(r.status, 200);
  assert.equal((await (await get(f, 1, 'type=script&slug=night-set')).json()).design, null);
  assert.equal((await get(f, 1, 'type=script&slug=nowhere')).status, 404);
});

test('a suspended account or a locked wiki cannot save a design, and only plain uploads are stored', async t => {
  const f = await fixture();
  t.after(() => f.finish());
  const store = new Map();
  f.env.ART = {
    async get(k) { const v = store.get(k); return v ? { customMetadata: v.meta, async json() { return JSON.parse(v.body); } } : null; },
    async put(k, body, o) { store.set(k, { body, meta: (o && o.customMetadata) || {} }); },
    async delete(k) { store.delete(k); },
  };
  f.db.prepare("INSERT INTO users(id,username,password_hash) VALUES(1,'user-1','')").run();
  f.state.sessions.set('sess:user-1', { userId: 1, username: 'user-1' });
  f.insert('scripts', 'night-set', { slug: 'night-set', name: 'Night Set', author: 'x', characters: ['off-imp'] });
  f.db.prepare('UPDATE scripts SET owner_id=1 WHERE slug=?').run('night-set');
  const body = { type: 'script', slug: 'night-set', design: { ...design,
    assets: { a1: 'data:image/png;base64,AAAA', bad: 'https://example.com/x.png', 'no"key': 'data:image/png;base64,AAAA' },
    fonts: { 'My Font': 'data:font/ttf;base64,AAAA', Evil: 'data:font/ttf;base64,AA"); } body{display:none} @font-face{src:url("x' } } };

  f.db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('wiki_locked','1')").run();
  assert.equal((await post(f, 1, body)).status, 423);
  f.db.prepare("DELETE FROM settings WHERE key='wiki_locked'").run();

  assert.equal((await post(f, 1, body)).status, 200);
  const saved = (await (await get(f, 0, 'type=script&slug=night-set')).json()).design;
  assert.deepEqual(Object.keys(saved.assets), ['a1']);
  assert.deepEqual(Object.keys(saved.fonts), ['My Font']);

  try { f.db.exec('ALTER TABLE users ADD COLUMN banned INTEGER NOT NULL DEFAULT 0'); } catch { /* already there */ }
  f.db.prepare('UPDATE users SET banned=1 WHERE id=1').run();
  assert.equal((await post(f, 1, body)).status, 403);
});

test('a save over another editor\'s newer design is refused unless forced', async t => {
  const f = await fixture();
  t.after(() => f.finish());
  const store = new Map();
  let n = 0;
  f.env.ART = {
    async get(k) { const v = store.get(k); return v ? { etag: v.etag, customMetadata: v.meta, async json() { return JSON.parse(v.body); } } : null; },
    async put(k, body, o) {
      const prev = store.get(k), c = o.onlyIf;
      if (c && (c.etagDoesNotMatch === '*' ? prev : !prev || prev.etag !== c.etagMatches)) return null;
      store.set(k, { body, etag: String(++n), meta: o.customMetadata });
      return store.get(k);
    },
    async delete(k) { store.delete(k); },
  };
  f.db.prepare("INSERT INTO users(id,username,password_hash) VALUES(1,'user-1','')").run();
  f.state.sessions.set('sess:user-1', { userId: 1, username: 'user-1' });
  f.insert('scripts', 'night-set', { slug: 'night-set', name: 'Night Set', author: 'x', characters: ['off-imp'] });
  f.db.prepare('UPDATE scripts SET owner_id=1 WHERE slug=?').run('night-set');
  const save = async (value, extra) => {
    const r = await post(f, 1, { type: 'script', slug: 'night-set', design: { ...design, options: { value } }, ...extra });
    return { status: r.status, ...(await r.json()) };
  };
  const pause = () => new Promise(r => setTimeout(r, 3));
  const now = async () => (await get(f, 1, 'type=script&slug=night-set')).json();

  const a = await save(1, { base: '' });
  assert.equal(a.status, 200);
  await pause();
  const b = await save(2, { base: a.savedAt });
  assert.equal(b.status, 200);
  for (const base of ['', a.savedAt]) {
    const c = await save(3, { base });
    assert.deepEqual([c.status, c.conflict, c.savedAt], [409, true, b.savedAt]);
  }
  assert.equal((await now()).design.options.value, 2);
  assert.equal((await save(4, { base: a.savedAt, force: true })).status, 200);
  assert.equal((await save(5)).status, 200, 'no base saves as before');

  // two at once on the same base: one is told
  const { savedAt } = await now();
  const both = await Promise.all([save(6, { base: savedAt }), save(7, { base: savedAt })]);
  assert.deepEqual(both.map(x => x.status).sort(), [200, 409]);
  assert.ok(both.find(x => x.status === 409).savedAt);

  f.env.ART.get = async () => { throw new Error('R2 down'); };
  assert.equal((await save(8, { base: 'x' })).status, 503, 'never written over a design that could not be read');
});
