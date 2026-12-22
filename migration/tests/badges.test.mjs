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
  const award = (over = {}) => admin({ action: 'award', username: 'member', badge: 'almanac', level: 'bronze', reason: 'Drew things', ...over });
  const shown = async () => (await call(null, '/api/user?u=member')).body.profile.badges;
  const dms = () => f.db.prepare('SELECT * FROM dms ORDER BY id').all();
  return { f, objects, call, admin, award, shown, dms };
}

test('a profile with no badges, before anything exists, says so', async t => {
  const { shown, call } = await setup(t);
  assert.deepEqual(await shown(), []);
  assert.deepEqual((await call('member', '/api/account/badges')).body.badges, []);
});

test('the first set is there once, with a committed picture for every level it has', async t => {
  const { admin, call } = await setup(t);
  const { body } = await call('admin', '/api/admin/badges');
  assert.equal(body.badges.length, 11);
  for (const b of body.badges) for (const src of Object.values(b.images)) {
    await access(new URL('../..' + src.split('?')[0], import.meta.url));
  }
  assert.equal((await admin({ action: 'delete', id: 'chatterbox' })).body.badges.length, 10);
  assert.equal((await call('admin', '/api/admin/badges')).body.badges.length, 10);
});

test('an award shows on the profile, a new level replaces it, and only a step up is announced', async t => {
  const { award, shown, dms } = await setup(t);
  assert.deepEqual(await shown(), []);   // cached for logged-out readers from here on
  let res = await award();
  assert.equal(res.status, 200); assert.equal(res.body.notified, true);
  let [b] = await shown();
  assert.equal(b.level, 'bronze'); assert.equal(b.reason, 'Drew things');
  assert.equal(b.image, '/assets/badges/almanac-bronze.webp?v=2');

  assert.equal((await award({ level: 'gold' })).body.had, 'bronze');
  const list = await shown();
  assert.equal(list.length, 1); assert.equal(list[0].level, 'gold');

  assert.equal((await award({ level: 'gold', reason: 'Drew more' })).body.notified, false);
  assert.equal((await shown())[0].reason, 'Drew more');
  assert.equal((await award({ level: 'silver' })).body.notified, false);

  assert.equal(dms().length, 2);
  assert.match(dms()[0].body, /given the Almanac badge \(bronze\)[^]*Drew things[^]*\/u\/member/);
  assert.match(dms()[1].body, /Almanac badge is now gold/);
  assert.equal(dms()[0].recipient_id, 2); assert.equal(dms()[0].sender_deleted, 1);
});

test('gold comes first, and taking one off leaves the rest', async t => {
  const { award, admin, shown } = await setup(t);
  await award(); await award({ badge: 'editor', level: 'gold' }); await award({ badge: 'chatterbox', level: 'silver' });
  assert.deepEqual((await shown()).map(b => b.level), ['gold', 'silver', 'bronze']);
  assert.equal((await admin({ action: 'remove', username: 'member', badge: 'chatterbox' })).body.removed, true);
  assert.deepEqual((await shown()).map(b => b.id), ['editor', 'almanac']);
});

test('a member hides their own badge and nobody else can', async t => {
  const { award, call, shown, dms } = await setup(t);
  await award();
  assert.equal((await call('other', '/api/account/badges', { id: 'almanac', hidden: true })).status, 404);
  assert.equal((await shown()).length, 1);
  assert.equal((await call('member', '/api/account/badges', { id: 'almanac', hidden: true })).status, 200);
  assert.deepEqual(await shown(), []);
  assert.equal((await call('member', '/api/account/badges')).body.badges[0].hidden, true);
  // Moving it up neither shows it again nor sends them to look for it.
  await award({ level: 'gold' });
  assert.deepEqual(await shown(), []);
  assert.doesNotMatch(dms()[1].body, /\/u\/member/);
  await call('member', '/api/account/badges', { id: 'almanac', hidden: false });
  assert.equal((await shown())[0].level, 'gold');
});

test('only an admin may see or change any of it', async t => {
  const { call, f } = await setup(t);
  for (const who of [null, 'member']) {
    assert.ok([401, 403].includes((await call(who, '/api/admin/badges')).status));
    assert.ok([401, 403].includes((await call(who, '/api/admin/badges', { action: 'award', username: 'member', badge: 'almanac', level: 'gold' })).status));
  }
  assert.equal((await call(null, '/api/account/badges')).status, 401);
  assert.equal((await call(null, '/api/account/badges', { id: 'almanac', hidden: true })).status, 401);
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
  assert.equal((await admin({ action: 'save', name: 'Judge', images: {} })).status, 400);
  assert.equal((await admin({ action: 'save', name: 'almanac', images })).status, 409);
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

/* ---- the automatic ones ---- */

const DONE = { ability: 'You win.', image: 'https://x.test/a.png', tags: 'Setup', lede: 'A finished line.',
  summaryBullets: ['It does this.'], howToRun: ['Do that.'], examples: ['Somebody won.'] };
async function auto(t) {
  const s = await setup(t);
  const { f } = s;
  const char = (slug, owner, data = {}, status = 'published') => {
    const d = { name: slug, team: 'townsfolk', ...data };
    f.db.prepare('INSERT INTO characters(slug,name,team,owner_id,data,status) VALUES(?,?,?,?,?,?)').run(slug, slug, d.team, owner, JSON.stringify(d), status);
  };
  const script = (slug, owner, data = {}, status = 'published') =>
    f.db.prepare('INSERT INTO scripts(slug,name,owner_id,data,status) VALUES(?,?,?,?,?)').run(slug, slug, owner, JSON.stringify({ name: slug, ...data }), status);
  const log = (who, action, type, slug, day = '2026-01-01') =>
    f.db.prepare('INSERT INTO activity_log(user_id,username,action,entity_type,entity_slug,ts) VALUES(?,?,?,?,?,?)').run(who, 'x', action, type, slug, day + ' 10:00:00');
  const has = who => Object.fromEntries((f.db.prepare('SELECT badge_id, level FROM badge_awards WHERE user_id=? AND level>0').all(who)).map(r => [r.badge_id, r.level]));
  const sweep = dryRun => s.admin({ action: 'sweep', dryRun });
  return { ...s, char, script, log, has, sweep };
}

test('the first hand-out counts everything, tells nobody, and a dry run writes nothing', async t => {
  const { char, script, log, has, sweep, dms, f } = await auto(t);
  for (let i = 0; i < 25; i++) char('done-' + i, 2, DONE);
  char('half', 2); char('hidden', 3, DONE, 'draft');
  char('theirs', 3, { jinxes: [{ slug: 'done-1', name: 'done-1', text: 'No.' }] });
  char('own-jinx', 2, { curata: true, curataOptOut: true, jinxes: [{ slug: 'half', name: 'half', text: 'No.' }, { id: 'imp', name: 'Imp', text: 'No.' }] });
  script('plain', 2); script('fancy', 3, { theme: { accent: '#ff0000' } }); script('draft', 2, { theme: { accent: '#ff0000' } }, 'draft');
  // 24 days of edits to one page, one of them ten times over, is 24 edits.
  for (let i = 1; i <= 24; i++) log(2, 'update', 'character', 'done-1', '2026-01-' + String(i).padStart(2, '0'));
  for (let i = 0; i < 10; i++) log(2, 'update', 'character', 'done-1');

  const dry = await sweep(undefined);
  assert.equal(dry.body.dryRun, true); assert.equal(dry.body.people, 2);
  assert.deepEqual(has(2), {});
  const res = await sweep(false);
  assert.equal(res.status, 200); assert.equal(res.body.launched, true); assert.equal(res.body.given, dry.body.given);
  assert.deepEqual(has(2), { almanac: 2, scriptwriter: 1 });
  assert.deepEqual(has(3), { matchmaker: 3, scriptwriter: 1, showman: 3 });
  assert.equal(f.db.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE name='dms'").get().n ? dms().length : 0, 0);

  assert.equal((await sweep(false)).body.given, 0);
});

test('helping hand is somebody else\u2019s page, not one you made and handed over', async t => {
  const { char, log, has, sweep } = await auto(t);
  char('a', 3); char('b', 3); char('c', 2); char('d', null);
  log(2, 'create', 'character', 'a'); log(2, 'update', 'character', 'a'); log(2, 'update', 'character', 'c'); log(2, 'update', 'character', 'gone');
  await sweep(false);
  assert.deepEqual(has(2), {});
  log(2, 'update', 'character', 'd');
  await sweep(false);
  assert.deepEqual(has(2), { 'helping-hand': 3 });
});

test('a character lent Curata by its collection counts', async t => {
  const { f, char, has, sweep } = await auto(t);
  char('a', 2);
  f.db.prepare("INSERT INTO collections(slug,display_name,data,status) VALUES('set','Set',?,'published')")
    .run(JSON.stringify({ id: 'set', displayName: 'Set', curata: true, include: ['a'] }));
  await sweep(false);
  assert.deepEqual(has(2), { curata: 3 });
});

test('after the first hand-out a comment that earns one says so, once', async t => {
  const { f, char, call, has, sweep, dms } = await auto(t);
  char('a', 2);
  await sweep(false);
  const say = async n => { for (let i = 0; i < n; i++) await call('member', '/api/comments', { type: 'character', slug: 'a', body: 'Comment ' + Math.random(), agree: true }); await f.settle(); };
  await say(9);
  assert.deepEqual(has(2), {});
  await say(2);
  assert.deepEqual(has(2), { chatterbox: 1 });
  const told = dms().filter(d => d.recipient_id === 2);
  assert.equal(told.length, 1);
  assert.match(told[0].body, /^You earned the Chatterbox \(bronze\) badge\.[^]*\/u\/member$/);
});

test('one taken away is not handed back, and an earned one never goes down', async t => {
  const { f, script, admin, award, has, shown, sweep } = await auto(t);
  script('a', 2); script('b', 2); script('c', 2);
  await sweep(false);
  assert.deepEqual(has(2), { scriptwriter: 2 });
  f.db.prepare("DELETE FROM scripts WHERE slug<>'a'").run();
  await sweep(false);
  assert.deepEqual(has(2), { scriptwriter: 2 });
  assert.equal((await shown())[0].about, 'Publish 3 scripts');

  const left = (await admin({ action: 'remove', username: 'member', badge: 'scriptwriter' })).body;
  assert.deepEqual(left.awards, []);
  await sweep(false);
  assert.deepEqual(await shown(), []);
  await award({ badge: 'scriptwriter', level: 'gold' });
  assert.equal((await shown())[0].level, 'gold');
});

test('a badge with one level can only be given at it', async t => {
  const { award, shown } = await setup(t);
  assert.equal((await award({ badge: 'showman', level: 'bronze' })).status, 400);
  assert.equal((await award({ badge: 'showman', level: 'gold' })).status, 200);
  assert.equal((await shown()).length, 1);
});

test('what the browser reports is counted per account and only for its own badges', async t => {
  const { f, call, has } = await auto(t);
  const hit = (who, badge) => call(who, '/api/badge-event', { badge });
  assert.equal((await hit(null, 'regular')).status, 401);
  assert.equal((await hit('member', 'almanac')).status, 400);
  assert.equal((await hit('member', 'icon-smith')).body.done, true);
  for (let i = 1; i < 50; i++) assert.equal((await hit('member', 'regular')).body.done, false);
  await f.settle();
  assert.deepEqual(has(2), { 'icon-smith': 3 });
  assert.equal((await hit('member', 'regular')).body.done, true);
  await f.settle();
  assert.deepEqual(has(2), { 'icon-smith': 3, regular: 3 });
  assert.deepEqual(has(3), {});
});

test('a suspended account earns nothing', async t => {
  const { f, script, has, sweep } = await auto(t);
  try { f.db.exec('ALTER TABLE users ADD COLUMN banned INTEGER NOT NULL DEFAULT 0'); } catch { /* there already */ }
  script('a', 2); f.db.prepare('UPDATE users SET banned=1 WHERE id=2').run();
  await sweep(false);
  assert.deepEqual(has(2), {});
});

test('the condition drawn on a badge matches what is counted', async () => {
  const { AUTO_BADGES } = await import('../../worker/badges.js');
  for (const b of AUTO_BADGES) {
    assert.deepEqual(Object.keys(b.text), Object.keys(b.steps));
    for (const [level, n] of Object.entries(b.steps)) if (n > 1) assert.match(b.text[level], new RegExp('\\b' + n + '\\b'));
  }
});
