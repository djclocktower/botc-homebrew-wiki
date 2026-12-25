import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './worker-fixture.mjs';

/* A save waits for the database many times, one answer after another, and for
   somebody far from it each wait is a tenth of a second. These count the
   waits, never the time, and check that asking for things together changed
   nothing about what a save checks, or in which order it writes. */

const CHAR = (slug, extra = {}) => ({ slug, name: 'My ' + slug, team: 'townsfolk', creator: 'Ana', ability: 'Does a thing.', art: 'art/' + slug + '.png', tags: 'Information', ...extra });
const PNG = 'data:image/png;base64,' + Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]), Buffer.alloc(60)]).toString('base64');

async function setup(t) {
  const f = await fixture();
  t.after(() => f.finish());
  f.db.exec('ALTER TABLE users ADD COLUMN session_gen INTEGER NOT NULL DEFAULT 0; ALTER TABLE users ADD COLUMN password_gen INTEGER NOT NULL DEFAULT 0; ALTER TABLE users ADD COLUMN banned INTEGER NOT NULL DEFAULT 0');
  for (const [id, name] of [[1, 'ana'], [2, 'bo'], [3, 'cy']]) {
    f.db.prepare("INSERT INTO users(id,username,password_hash) VALUES(?,?,'')").run(id, name);
    f.state.sessions.set('sess:' + name, { userId: id, username: name });
  }
  f.insert('characters', 'mine', CHAR('mine'));
  f.insert('scripts', 'set', { slug: 'set', name: 'Set', author: 'Ana', characters: [] });
  f.insert('collections', 'coll', { id: 'coll', displayName: 'Coll', author: 'Ana' });
  for (const table of ['characters', 'scripts', 'collections']) f.db.prepare(`UPDATE ${table} SET owner_id=1`).run();
  f.env.ART = { head: async () => null, get: async () => null, put: async () => ({ etag: 'x' }), delete: async () => {} };
  f.post = (who, path, body) => f.request(path, { method: 'POST', body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', ...(who ? { Cookie: 'botc_session=' + who } : {}) } });
  return f;
}

// How many times the reply had to wait for the database: every query sent
// before the last ones were answered counts as one wait.
async function waits(f, send) {
  await (await send()).text();        // the first request in a new copy also looks at the schema
  await f.settle();
  const now = Date.now; Date.now = () => now() + 60000;   // past the version memo
  let waiting = [], rounds = 0, done = false;
  f.state.intercept = ({ value }) => new Promise(ok => waiting.push(() => ok(value)));
  try {
    const reply = send().finally(() => { done = true; });
    for (let idle = 0; !done && idle < 200; ) {
      for (let i = 0; i < 20 && !done; i++) await new Promise(ok => setImmediate(ok));
      if (done || !waiting.length) { idle++; continue; }
      idle = 0; rounds++;
      waiting.splice(0).forEach(go => go());
    }
    const res = await reply;
    f.state.intercept = null;
    waiting.splice(0).forEach(go => go());
    assert.equal(res.status, 200, await res.clone().text());
    await f.settle();
    return rounds;
  } finally { f.state.intercept = null; Date.now = now; }
}

test('each kind of save waits for the database no more often than it has to', async t => {
  const f = await setup(t);
  let n = 0;
  const kinds = {
    'a character': [9, () => f.post('ana', '/api/character', CHAR('mine', { tips: ['t' + ++n] }))],
    'a new character': [13, () => f.post('ana', '/api/character', CHAR('new-' + ++n))],
    'a script': [6, () => f.post('ana', '/api/script', { slug: 'set', name: 'Set', author: 'Ana', characters: [], description: 'd' + ++n })],
    'a collection': [6, () => f.post('ana', '/api/collection', { slug: 'coll', id: 'coll', displayName: 'Coll', description: 'd' + ++n })],
    'an icon': [6, () => f.post('ana', '/api/upload', { key: 'art/mine.png', data: PNG })],
    'a comment': [4, () => f.post('ana', '/api/comments', { type: 'character', slug: 'mine', body: 'hi ' + ++n, agree: true })],
    'a favorite': [4, () => f.post('ana', '/api/favorite', { type: 'character', slug: 'mine', on: true })],
    // Four editors are looked up together, so they cost one more wait and not four.
    'a page with editors': [10, () => f.post('ana', '/api/character', CHAR('mine', { tips: ['t' + ++n], publicEdit: 'approved', editors: [{ id: 2 }, { id: 3 }, { id: 2 }, { id: 3 }] }))]
  };
  for (const [name, [most, send]] of Object.entries(kinds)) {
    const got = await waits(f, send);
    assert.ok(got <= most, `saving ${name} waited ${got} times, not ${most}`);
  }
});

test('reads sent early are not answers: every refusal still comes, and comes first in the old order', async t => {
  const f = await setup(t);
  const save = (who, extra) => f.post(who, '/api/character', CHAR('mine', extra));
  const stored = () => f.db.prepare("SELECT data FROM characters WHERE slug='mine'").get().data;
  const before = stored();
  const refused = async (status, error, who = 'ana', extra) => {
    const res = await save(who, extra);
    assert.equal(res.status, status);
    assert.match((await res.json()).error, error);
    assert.equal(stored(), before);
  };
  const set = (k, v) => f.db.prepare('INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)').run(k, v);
  await refused(401, /Not logged in/, '');
  // Protected, and somebody else saved it since: protection is what is said.
  set('protected:character:mine', '1');
  await refused(423, /protected by an admin/, 'ana', { baseUpdatedAt: '2020-01-01 00:00:00' });
  // Over the limit as well: the limit is said, even for a body nobody could read.
  f.db.prepare("INSERT OR REPLACE INTO rate_limits(key,n,expires) VALUES('rl:wchar:u1',200,4000000000)").run();
  await refused(429, /Too many character saves/);
  assert.equal(f.db.prepare("SELECT n FROM rate_limits WHERE key='rl:wchar:u1'").get().n, 201, 'and it is counted');
  assert.equal((await f.request('/api/character', { method: 'POST', body: '{', headers: { Cookie: 'botc_session=ana' } })).status, 429);
  set('wiki_locked', '1');
  await refused(423, /wiki is locked/);
  f.db.exec('UPDATE users SET banned=1 WHERE id=1');
  await refused(403, /suspended/);
  f.db.exec('UPDATE users SET session_gen=1 WHERE id=1');   // signed out everywhere
  await refused(401, /Not logged in/);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM revisions').get().n, 0);
  f.db.exec("DELETE FROM settings WHERE key IN ('wiki_locked','protected:character:mine')");
  await refused(403, /^Another account/, 'bo', { baseUpdatedAt: '2020-01-01 00:00:00' });
});

test('an early read that fails is a failed read', async t => {
  const f = await setup(t);
  await f.post('ana', '/api/character', CHAR('mine', { tips: ['first'] }));
  await f.settle();
  const fail = async (what, body = CHAR('mine', { tips: ['second'] })) => {
    f.state.intercept = ({ sql, value }) => { if (what.test(sql)) throw new Error('D1 is away'); return value; };
    const res = await f.post('ana', '/api/character', body);
    f.state.intercept = null; await f.settle();
    return { status: res.status, body: await res.json() };
  };
  const row = /updated_at, url_slug FROM characters WHERE slug=\?/;
  let r = await fail(row);
  assert.equal(r.status, 503, 'a page that could not be read is not a new page');
  r = await fail(/^SELECT value FROM settings WHERE key=\?$/);
  assert.equal(r.status, 423, 'protection that could not be read counts as protected');
  r = await fail(/r\.from_slug=\? AND/, CHAR('newer'));
  assert.equal(r.status, 503);
  r = await fail(/slug IN \(\?,\?,\?,\?\) LIMIT 1/, CHAR('newer'));
  assert.equal(r.status, 503);
  assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM characters WHERE slug='newer'").get().n, 0);
  assert.deepEqual(JSON.parse(f.db.prepare("SELECT data FROM characters WHERE slug='mine'").get().data).tips, ['first']);
});

test('the writes of a save keep their order: the old version, the page, its address, the version, the log', async t => {
  const f = await setup(t);
  await f.post('ana', '/api/character', CHAR('mine'));
  await f.settle();
  const add = f.db.prepare("INSERT INTO revisions(entity_type,slug,data) VALUES('character','mine',?)");
  for (let i = 0; i < 60; i++) add.run('{"i":' + i + '}');
  const names = [[/^INSERT INTO revisions/, 'revision'], [/^INSERT INTO characters/, 'page'], [/^UPDATE characters SET url_slug=\?/, 'address'], [/^WITH old AS/, 'version'], [/^INSERT INTO activity_log/, 'log']];
  const order = [];
  // Each write is held open for a while: one sent before the last was answered would show.
  f.state.intercept = async ({ sql, value }) => {
    const hit = names.find(([re]) => re.test(sql.trim()));
    if (!hit) return value;
    order.push('>' + hit[1]);
    await new Promise(ok => setTimeout(ok, 5));
    order.push('<' + hit[1]);
    return value;
  };
  const res = await f.post('ana', '/api/character', CHAR('mine', { creator: 'Somebody New' }));
  f.state.intercept = null;
  assert.equal(res.status, 200);
  assert.deepEqual(order.slice(0, 10), ['>revision', '<revision', '>page', '<page', '>address', '<address', '>version', '<version', '>log', '<log']);
  await f.settle();
  assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM revisions WHERE slug='mine'").get().n, 50, 'the oldest are still taken off');
  assert.equal(f.db.prepare("SELECT edited_by FROM revisions ORDER BY id DESC LIMIT 1").get().edited_by, 'ana');
  assert.deepEqual([...new Set(f.db.prepare('SELECT username FROM activity_log').all().map(r => r.username))], ['ana']);
});
