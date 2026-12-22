import test from 'node:test';
import assert from 'node:assert/strict';
import { access } from 'node:fs/promises';
import { fixture } from './worker-fixture.mjs';

/* Badges: an admin gives one at a level, the member sees it on their profile,
   is told, and may hide it. */

function png(w, h) {
  const b = Buffer.alloc(64, 7);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b);
  b.writeUInt32BE(13, 8); b.write('IHDR', 12, 'latin1'); b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20);
  return 'data:image/png;base64,' + b.toString('base64');
}

async function setup(t) {
  const f = await fixture(); t.after(() => f.finish());
  const user = (id, name, admin) => {
    f.db.prepare("INSERT INTO users(id,username,password_hash,is_admin) VALUES(?,?,'',?)").run(id, name, admin ? 1 : 0);
    f.state.sessions.set('sess:' + name, { userId: id, username: name, isAdmin: !!admin });
  };
  user(1, 'admin', true); user(2, 'member'); user(3, 'other');
  const objects = new Map();
  f.env.ART = {
    async put(key, body) { objects.set(key, Buffer.from(body)); },
    async get() { return null; }, async head() { return null; },
    async delete(keys) { for (const k of [].concat(keys)) objects.delete(k); }
  };
  const call = async (who, path, body) => {
    const res = await f.request(path, {
      ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
      headers: { 'Content-Type': 'application/json', ...(who ? { Cookie: 'botc_session=' + who } : {}) }
    });
    return { status: res.status, body: await res.json() };
  };
  const admin = body => call('admin', '/api/admin/badges', body);
  const award = (over = {}) => admin({ action: 'award', username: 'member', badge: 'artist', level: 'bronze', reason: 'Drew things', ...over });
  const shown = async () => (await call(null, '/api/user?u=member')).body.profile.badges;
  const dms = () => f.db.prepare('SELECT * FROM dms ORDER BY id').all();
  return { f, objects, call, admin, award, shown, dms };
}

test('a profile with no badges, before anything exists, says so', async t => {
  const { shown, call } = await setup(t);
  assert.deepEqual(await shown(), []);
  assert.deepEqual((await call('member', '/api/account/badges')).body.badges, []);
});

test('the first set is there once, with a committed picture for every level', async t => {
  const { admin, call } = await setup(t);
  const { body } = await call('admin', '/api/admin/badges');
  assert.equal(body.badges.length, 5);
  for (const b of body.badges) for (const src of Object.values(b.images)) {
    await access(new URL('../..' + src.split('?')[0], import.meta.url));
  }
  assert.equal((await admin({ action: 'delete', id: 'founder' })).body.badges.length, 4);
  assert.equal((await call('admin', '/api/admin/badges')).body.badges.length, 4);
});

test('an award shows on the profile, a new level replaces it, and only a step up is announced', async t => {
  const { award, shown, dms } = await setup(t);
  assert.deepEqual(await shown(), []);   // cached for logged-out readers from here on
  let res = await award();
  assert.equal(res.status, 200); assert.equal(res.body.notified, true);
  let [b] = await shown();
  assert.equal(b.level, 'bronze'); assert.equal(b.reason, 'Drew things');
  assert.equal(b.image, '/assets/badges/artist-bronze.webp?v=1');

  assert.equal((await award({ level: 'gold' })).body.had, 'bronze');
  const list = await shown();
  assert.equal(list.length, 1); assert.equal(list[0].level, 'gold');

  assert.equal((await award({ level: 'gold', reason: 'Drew more' })).body.notified, false);
  assert.equal((await shown())[0].reason, 'Drew more');
  assert.equal((await award({ level: 'silver' })).body.notified, false);

  assert.equal(dms().length, 2);
  assert.match(dms()[0].body, /given the Artist badge \(bronze\)[^]*Drew things[^]*\/u\/member/);
  assert.match(dms()[1].body, /Artist badge is now gold/);
  assert.equal(dms()[0].recipient_id, 2); assert.equal(dms()[0].sender_deleted, 1);
});

test('gold comes first, and taking one off leaves the rest', async t => {
  const { award, admin, shown } = await setup(t);
  await award(); await award({ badge: 'playtester', level: 'gold' }); await award({ badge: 'founder', level: 'silver' });
  assert.deepEqual((await shown()).map(b => b.level), ['gold', 'silver', 'bronze']);
  assert.equal((await admin({ action: 'remove', username: 'member', badge: 'founder' })).body.removed, true);
  assert.deepEqual((await shown()).map(b => b.id), ['playtester', 'artist']);
});

test('a member hides their own badge and nobody else can', async t => {
  const { award, call, shown, dms } = await setup(t);
  await award();
  assert.equal((await call('other', '/api/account/badges', { id: 'artist', hidden: true })).status, 404);
  assert.equal((await shown()).length, 1);
  assert.equal((await call('member', '/api/account/badges', { id: 'artist', hidden: true })).status, 200);
  assert.deepEqual(await shown(), []);
  assert.equal((await call('member', '/api/account/badges')).body.badges[0].hidden, true);
  // Moving it up neither shows it again nor sends them to look for it.
  await award({ level: 'gold' });
  assert.deepEqual(await shown(), []);
  assert.doesNotMatch(dms()[1].body, /\/u\/member/);
  await call('member', '/api/account/badges', { id: 'artist', hidden: false });
  assert.equal((await shown())[0].level, 'gold');
});

test('only an admin may see or change any of it', async t => {
  const { call, f } = await setup(t);
  for (const who of [null, 'member']) {
    assert.ok([401, 403].includes((await call(who, '/api/admin/badges')).status));
    assert.ok([401, 403].includes((await call(who, '/api/admin/badges', { action: 'award', username: 'member', badge: 'artist', level: 'gold' })).status));
  }
  assert.equal((await call(null, '/api/account/badges')).status, 401);
  assert.equal((await call(null, '/api/account/badges', { id: 'artist', hidden: true })).status, 401);
  assert.equal(f.db.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE name='badge_awards'").get().n, 0);
});

test('a bad award is refused, not guessed at', async t => {
  const { award, shown } = await setup(t);
  assert.equal((await award({ username: 'nobody' })).status, 404);
  assert.equal((await award({ badge: 'nothing' })).status, 404);
  assert.equal((await award({ level: 'platinum' })).status, 400);
  assert.equal((await award({ reason: 'x'.repeat(141) })).status, 400);
  assert.deepEqual(await shown(), []);
});

test('a badge can be added, edited and deleted, and its old pictures go with it', async t => {
  const { admin, award, shown, objects } = await setup(t);
  const images = { bronze: png(480, 480), silver: png(480, 480), gold: png(480, 480) };
  assert.equal((await admin({ action: 'save', name: 'Judge', images: { gold: images.gold } })).status, 400);
  assert.equal((await admin({ action: 'save', name: 'artist', images })).status, 409);
  assert.equal((await admin({ action: 'save', name: 'Judge', images: { ...images, gold: png(4000, 4000) } })).status, 400);
  assert.equal((await admin({ action: 'save', name: 'Judge', images: { ...images, gold: 'data:image/svg+xml;base64,PHN2Zz4=' } })).status, 400);
  assert.equal(objects.size, 0, 'nothing is stored for a refused badge');

  const made = (await admin({ action: 'save', name: 'Judge', about: 'Judged a jam', images })).body.badges.find(b => b.name === 'Judge');
  assert.equal(objects.size, 3);
  await award({ badge: made.id, level: 'gold' });
  assert.equal((await shown())[0].about, 'Judged a jam');

  const edited = (await admin({ action: 'save', id: made.id, name: 'Jam Judge', about: '', images: { gold: images.gold } })).body.badges.find(b => b.id === made.id);
  assert.equal(edited.images.bronze, made.images.bronze);
  assert.notEqual(edited.images.gold, made.images.gold);
  assert.equal(objects.size, 3);
  assert.equal((await shown())[0].name, 'Jam Judge');

  await admin({ action: 'delete', id: made.id });
  assert.equal(objects.size, 0);
  assert.deepEqual(await shown(), []);
});

test('giving a badge leaves the character feeds cached', async t => {
  const { f, award } = await setup(t);
  await f.hooks.bumpContentVersion(f.env, 'news');   // onto the per-type counters
  const before = await f.hooks.contentVersion(f.env, ['character', 'collection']);
  await award();
  assert.equal(await f.hooks.contentVersion(f.env, ['character', 'collection']), before);
});
