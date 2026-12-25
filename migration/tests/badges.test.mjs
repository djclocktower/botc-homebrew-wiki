import test from 'node:test';
import assert from 'node:assert/strict';
import { access } from 'node:fs/promises';
import { fixture } from './worker-fixture.mjs';
import { BADGE_ART_V } from '../../worker/badges.js';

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
  assert.equal(body.badges.length, 35);
  for (const b of body.badges) for (const src of Object.values(b.images)) {
    await access(new URL('../..' + src.split('?')[0], import.meta.url));
  }
  assert.equal((await admin({ action: 'delete', id: 'chatterbox' })).body.badges.length, 34);
  assert.equal((await call('admin', '/api/admin/badges')).body.badges.length, 34);
});

test('an award shows on the profile, a new level replaces it, and only a step up is announced', async t => {
  const { award, shown, dms } = await setup(t);
  assert.deepEqual(await shown(), []);   // cached for logged-out readers from here on
  let res = await award();
  assert.equal(res.status, 200); assert.equal(res.body.notified, true);
  let [b] = await shown();
  assert.equal(b.level, 'bronze'); assert.equal(b.reason, 'Drew things');
  assert.equal(b.image, '/assets/badges/almanac-bronze.webp?v=' + BADGE_ART_V);

  assert.equal((await award({ level: 'gold' })).body.had, 'bronze');
  const list = await shown();
  assert.equal(list.length, 1); assert.equal(list[0].level, 'gold');

  assert.equal((await award({ level: 'gold', reason: 'Drew more' })).body.notified, false);
  assert.equal((await shown())[0].reason, 'Drew more');
  assert.equal((await award({ level: 'silver' })).body.notified, false);

  // The first was still unread, so the step up took its place.
  assert.deepEqual(dms().map(d => d.body), ['You have a new badge.\n\nGold: Almanac\n\nAlmanac: \u201cDrew things\u201d\n\nSee it on your profile: https://botchomebrew.wiki/u/member']);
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
  const { f, award, call, shown, dms } = await setup(t);
  await award();
  f.db.prepare("UPDATE dms SET read_at='2026-01-01'").run();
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

test('the first hand-out counts everything, tells each person once, and a dry run writes nothing', async t => {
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
  assert.deepEqual(has(2), { almanac: 2, 'town-square': 2, scriptwriter: 1, wordsmith: 3 });
  assert.deepEqual(has(3), { matchmaker: 1, scriptwriter: 1, showman: 1 });
  assert.deepEqual(dms().map(d => [d.recipient_id, d.body.split('\n\n').slice(0, 2).join('|')]).sort(), [
    [2, 'You have 4 new badges.|Gold: Wordsmith\nSilver: Almanac, Town Square\nBronze: Scriptwriter'],
    [3, 'You have 3 new badges.|Bronze: Scriptwriter, Showman, Matchmaker']]);

  assert.equal((await sweep(false)).body.given, 0);
  assert.equal(dms().length, 2);
});

test('helping hand is somebody else\u2019s page, not one you made and handed over', async t => {
  const { char, log, has, sweep } = await auto(t);
  char('a', 3); char('b', 3); char('c', 2); char('d', null);
  log(2, 'create', 'character', 'a'); log(2, 'update', 'character', 'a'); log(2, 'update', 'character', 'c'); log(2, 'update', 'character', 'gone');
  await sweep(false);
  assert.deepEqual(has(2), {});
  log(2, 'update', 'character', 'd');
  await sweep(false);
  assert.deepEqual(has(2), { 'helping-hand': 1 });
});

test('helping hand looks at each edited page once, however many you made', async t => {
  const { f, char, log, sweep, award, call, has } = await auto(t);
  for (let i = 0; i < 30; i++) { char('mine-' + i, i % 2 ? 2 : 3); log(2, 'create', 'character', 'mine-' + i); log(2, 'update', 'character', 'mine-' + i); }
  // A create with no page, another kind of page or somebody else's rules nothing out.
  char('theirs', 3); log(2, 'update', 'character', 'theirs'); log(2, 'create', 'character', null); log(2, 'create', 'script', 'theirs'); log(3, 'create', 'character', 'theirs');
  await sweep(false);
  assert.equal(has(2)['helping-hand'], 1);
  await award({ badge: 'helping-hand' });
  const ran = f.calls.length;
  const { body } = await call(null, '/api/badge?u=member&badge=helping-hand');
  assert.deepEqual([body.n, body.items.map(i => i.name)], [1, ['theirs']]);
  // The list and the count. Neither may read a whole set through again for each page.
  const asked = f.calls.slice(ran).map(c => c.sql).filter(sql => sql.includes('edited'));
  assert.equal(asked.length, 2);
  for (const sql of asked) {
    const top = f.db.prepare('EXPLAIN QUERY PLAN ' + sql).all(2, 2).filter(r => !r.parent && /^SCAN /.test(r.detail)).map(r => r.detail);
    assert.deepEqual(top, ['SCAN e']);
  }
});

test('a character lent Curata by its collection counts', async t => {
  const { f, char, has, sweep } = await auto(t);
  char('a', 2);
  f.db.prepare("INSERT INTO collections(slug,display_name,data,status) VALUES('set','Set',?,'published')")
    .run(JSON.stringify({ id: 'set', displayName: 'Set', curata: true, include: ['a'] }));
  await sweep(false);
  assert.deepEqual(has(2), { curata: 1 });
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
  assert.match(told[0].body, /^You have a new badge\.\n\nBronze: Chatterbox\n\n[^]*\/u\/member$/);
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
  assert.equal((await award({ badge: 'founder', level: 'bronze' })).status, 400);
  assert.equal((await award({ badge: 'founder', level: 'gold' })).status, 200);
  assert.equal((await shown()).length, 1);
});

test('what the browser reports is counted per account and only for its own badges', async t => {
  const { f, call, has } = await auto(t);
  const hit = (who, badge) => call(who, '/api/badge-event', { badge });
  assert.equal((await hit(null, 'regular')).status, 401);
  assert.equal((await hit('member', 'almanac')).status, 400);
  assert.equal((await hit('member', 'icon-smith')).body.done, false);
  assert.equal((await hit('member', 'lost')).body.done, true);
  for (let i = 1; i < 50; i++) assert.equal((await hit('member', 'regular')).body.done, false);
  await f.settle();
  assert.deepEqual(has(2), { 'icon-smith': 1, lost: 3, regular: 2 });
  assert.equal((await hit('member', 'regular')).body.done, true);
  await f.settle();
  assert.deepEqual(has(2), { 'icon-smith': 1, lost: 3, regular: 3 });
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
  const { AUTO_BADGES, BADGES, SAVE_BADGES } = await import('../../worker/badges.js');
  for (const b of BADGES) for (const t of Object.values(b.text)) assert.doesNotMatch(t, /['\u2019]/, 'the font has no apostrophe');
  for (const id of Object.values(SAVE_BADGES).flat()) assert.ok(AUTO_BADGES.some(b => b.id === id), id);
  for (const b of AUTO_BADGES) {
    assert.deepEqual(Object.keys(b.text), Object.keys(b.steps));
    for (const [level, n] of Object.entries(b.steps)) if (n > 1) assert.match(b.text[level], new RegExp('\\b' + n.toLocaleString('en-US') + '\\b'));
  }
});

test('the ones about what other people did', async t => {
  const { f, char, script, has, sweep, call } = await auto(t);
  char('a', 2); char('b', 2);
  script('mine', 2, { characters: ['a'] }); script('theirs', 3, { characters: ['a', 'b', 'off-imp'] });
  for (let i = 10; i < 20; i++) f.db.prepare("INSERT INTO users(id,username,password_hash) VALUES(?,?,'')").run(i, 'reader' + i);
  await call('member', '/api/favorites');
  await call('member', '/api/favorite', { type: 'character', slug: 'a', on: true });   // your own does not count
  for (let i = 10; i < 19; i++) f.db.prepare("INSERT INTO favorites(user_id,entity_type,slug) VALUES(?,'character','a'),(?,'character','b')").run(i, i);
  await sweep(false);
  assert.deepEqual(has(2), { ensemble: 1, teensy: 1, scriptwriter: 1 });
  assert.deepEqual(has(3), { teensy: 1, scriptwriter: 1 });
  f.db.prepare("INSERT INTO favorites(user_id,entity_type,slug) VALUES(19,'character','b')").run();
  await call('other', '/api/comments', { type: 'character', slug: 'a', body: 'Hello', agree: true });
  f.db.prepare("INSERT INTO comments(entity_type,slug,user_id,body) SELECT 'character','a',id,'x' FROM users WHERE id BETWEEN 10 AND 13").run();
  f.db.exec("CREATE TABLE IF NOT EXISTS page_views (entity_type TEXT NOT NULL, slug TEXT NOT NULL, day TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (entity_type, slug, day))");
  f.db.prepare("INSERT INTO page_views VALUES('character','a','2026-01-01',600),('character','b','2026-01-01',300),('script','mine','2026-01-02',100)").run();
  await sweep(false);
  assert.deepEqual(has(2), { ensemble: 1, teensy: 1, scriptwriter: 1, beloved: 1, 'talk-of-the-town': 1, 'crowd-pleaser': 1 });
});

test('types, Demons, Traveller art, drafts, articles, collections, galleries and years', async t => {
  const { f, char, has, sweep, call } = await auto(t);
  for (const [i, team] of ['townsfolk', 'outsider', 'minion', 'traveller', 'other'].entries()) char('t' + i, 2, { team, ability: 'x'.repeat(39 + (i % 2)) });
  for (let i = 0; i < 5; i++) char('d' + i, 3, { team: 'demon' });
  char('both', 3, { team: 'traveller', art: 'art/both.png', artAlt: 'art/both-alt.png', artAlt2: 'art/both-alt2.png' });
  char('good', 2, { team: 'traveller', art: 'art/good.png', artAlt: 'art/good-alt.png' });
  for (let i = 0; i < 10; i++) char('draft' + i, 2, {}, 'draft');
  await call('member', '/api/wiki-page', { title: 'A guide', body: 'Words.', parentType: 'article', status: 'published' });
  f.db.prepare("INSERT INTO collections(slug,display_name,owner_id,data,status) VALUES('c','C',3,?,'published')").run(JSON.stringify({ id: 'c', displayName: 'C' }));
  f.db.prepare("INSERT INTO settings(key,value) VALUES('starlit_uploaders',?)").run(JSON.stringify([{ id: 3, username: 'other' }]));
  f.db.prepare("UPDATE users SET created_at=datetime('now','-800 day') WHERE id=3").run();
  await f.settle();
  await sweep(false);
  assert.deepEqual(has(2), { 'full-bag': 1, wordsmith: 1, hoarder: 1, scholar: 1 });
  assert.deepEqual(has(3), { 'demon-lord': 1, 'two-faced': 1, collector: 1, gallerist: 3, birthday: 2 });
});

test('a save marks what only that moment can tell, once a page', async t => {
  const { f, char, call, has, sweep } = await auto(t);
  const mark = () => f.db.prepare('SELECT user_id, badge_id, mark, n FROM badge_counts ORDER BY badge_id').all().map(r => ({ ...r }));
  char('old', 3, { ...DONE, tags: '', publicEdit: 'all' });
  f.db.prepare("UPDATE characters SET updated_at=datetime('now','-400 day')").run();
  await sweep(false);
  const save = tags => call('member', '/api/character', { slug: 'old', name: 'old', team: 'townsfolk', ...DONE, tags, status: 'published' });
  assert.equal((await save('Setup')).status, 200); await f.settle();
  assert.deepEqual(mark(), [{ user_id: 2, badge_id: 'necromancer', mark: 'character old', n: 1 }, { user_id: 2, badge_id: 'tagger', mark: 'old', n: 1 }]);
  assert.deepEqual(has(2), { 'helping-hand': 1, necromancer: 1 });
  await save(''); await save('Setup'); await f.settle();
  assert.equal(mark().length, 2); assert.ok(mark().every(m => m.n === 1));
});

test('characters tagged before the badge existed count towards it', async t => {
  const { f, char, sweep, call, has } = await auto(t);
  for (let i = 0; i < 10; i++) char('c' + i, 3, { ...DONE, tags: '', publicEdit: 'all' });
  for (let i = 0; i < 10; i++) await call('member', '/api/character', { slug: 'c' + i, name: 'c' + i, team: 'townsfolk', ...DONE, tags: 'Setup', status: 'published' });
  await f.settle();
  f.db.exec("DELETE FROM badge_counts; DELETE FROM badge_awards");
  await sweep(false);
  assert.equal(has(2).tagger, 1);
});

test('the dashboard lists the newest, or one person', async t => {
  const { f, admin, call } = await setup(t);
  await admin({ action: 'award', username: 'member', badge: 'founder', level: 'gold' });
  await admin({ action: 'award', username: 'other', badge: 'founder', level: 'gold' });
  const all = (await call('admin', '/api/admin/badges')).body;
  assert.equal(all.awards.length, 2); assert.equal(all.total, 2); assert.equal(all.of, '');
  assert.equal(all.badges.find(b => b.id === 'founder').held, 2);
  const one = (await call('admin', '/api/admin/badges?user=member')).body;
  assert.deepEqual(one.awards.map(a => a.username), ['member']); assert.equal(one.of, 'member');
});

test('a badge added to the list later still arrives, and a deleted one does not come back', async t => {
  const { f, admin, call } = await setup(t);
  await admin({ action: 'delete', id: 'lost' });
  f.db.prepare("DELETE FROM badges WHERE id='gambler'").run();
  f.db.prepare("UPDATE settings SET value=replace(value,',gambler','') WHERE key='badges_seeded'").run();
  const g = await fixture(); t.after(() => g.finish());
  g.env.DB = f.env.DB;
  g.state.sessions.set('sess:admin', { userId: 1, username: 'admin', isAdmin: true });
  const res = await (await g.request('/api/admin/badges', { headers: { Cookie: 'botc_session=admin' } })).json();
  assert.ok(res.badges.some(b => b.id === 'gambler')); assert.ok(!res.badges.some(b => b.id === 'lost'));
});

test('several badges are one message: a save before launch, and an unread one that grows', async t => {
  const { f, char, script, call, admin, sweep, dms, has } = await auto(t);
  char('a', 3); script('a', 2);
  for (let i = 0; i < 10; i++) await call('member', '/api/comments', { type: 'character', slug: 'a', body: 'Comment ' + i, agree: true });
  await f.settle();
  assert.deepEqual(has(2), { chatterbox: 1 });                       // given at once, in silence
  const mine = () => dms().filter(d => d.recipient_id === 2 && /badge/.test(d.body)).map(d => d.body.split('\n\n').slice(0, -1).join('|'));
  assert.deepEqual(mine(), []);
  await sweep(false);
  assert.equal(mine().length, 1);
  assert.match(mine()[0], /^You have 2 new badges\.\|Bronze: /); assert.match(mine()[0], /Chatterbox/); assert.match(mine()[0], /Scriptwriter/);

  script('b', 2); script('c', 2); await sweep(false);                 // a step up, still unread
  await admin({ action: 'award', username: 'member', badge: 'founder', level: 'gold', reason: 'Day one' });
  await admin({ action: 'award', username: 'member', badge: 'bug-hunter', level: 'bronze' });
  assert.deepEqual(mine(), ['You have 4 new badges.|Gold: Founder\nSilver: Scriptwriter\nBronze: Chatterbox, Bug Hunter|Founder: \u201cDay one\u201d']);

  f.db.prepare("UPDATE dms SET read_at='2026-01-01'").run();          // read: the next is its own
  script('d', 2); script('e', 2); await sweep(false);
  assert.equal(mine().length, 2); assert.equal(mine()[1], 'You have a new badge.|Gold: Scriptwriter');
});

test('a hand-out to a few hundred people is still one message each', async t => {
  const { f, script, sweep, dms } = await auto(t);
  for (let i = 10; i < 310; i++) { f.db.prepare("INSERT INTO users(id,username,password_hash) VALUES(?,?,'')").run(i, 'user' + i); script('s' + i, i); }
  assert.equal((await sweep(false)).status, 200);
  assert.equal(new Set(dms().map(d => d.recipient_id)).size, 300); assert.equal(dms().length, 300);
});

/* ---- the card behind a badge ---- */

test('a badge\u2019s card names the scripts your characters are on, and who is on them', async t => {
  const { f, char, script, award, call, sweep } = await auto(t);
  char('a', 2, { name: 'Alewife' }); char('b', 2); char('hid', 2, {}, 'draft');
  f.db.prepare("UPDATE characters SET name='Alewife', url_slug='set/alewife' WHERE slug='a'").run();
  script('theirs', 3, { characters: ['a', 'b', 'hid', 'off-imp'] }); script('mine', 2, { characters: ['a'] });
  script('unseen', 3, { characters: ['a'] }, 'draft');
  assert.equal((await call(null, '/api/badge?u=member&badge=ensemble')).status, 404, 'not theirs yet');
  await sweep(false);
  const card = async (who, badge) => (await call(who, '/api/badge?u=member&badge=' + badge)).body;
  assert.deepEqual(await card(null, 'ensemble'), { items: [{ name: 'theirs', href: '/s/theirs', note: 'Alewife, b' }], n: 1 });
  assert.deepEqual((await card('member', 'ensemble')).next, { level: 'silver', n: 5 });
  await award({ badge: 'town-square' });
  assert.deepEqual((await card(null, 'town-square')).items, [{ name: 'Alewife', href: '/c/set/alewife' }, { name: 'b', href: '/c/b' }]);
  await award({ badge: 'founder', level: 'gold' });
  assert.deepEqual(await card(null, 'founder'), { items: [] });
  await call('member', '/api/account/badges', { id: 'ensemble', hidden: true });
  assert.equal((await call(null, '/api/badge?u=member&badge=ensemble')).status, 404);
  assert.equal((await card('member', 'ensemble')).items.length, 1);
  assert.equal((await call(null, '/api/badge?u=nobody&badge=ensemble')).status, 404);
});

test('drafts, views and who saved what are for the account itself', async t => {
  const { f, char, award, call } = await auto(t);
  char('a', 2); char('secret', 2, {}, 'draft');
  await call('member', '/api/favorites'); await call('other', '/api/favorite', { type: 'character', slug: 'a', on: true });
  f.db.exec("CREATE TABLE IF NOT EXISTS page_views (entity_type TEXT NOT NULL, slug TEXT NOT NULL, day TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (entity_type, slug, day))");
  f.db.prepare("INSERT INTO page_views VALUES('character','a','2026-01-01',1200),('character','a','2026-01-02',34)").run();
  for (const badge of ['hoarder', 'beloved', 'crowd-pleaser', 'regular']) await award({ badge });
  for (const who of [null, 'other', 'admin']) {
    const got = async b => (await call(who, '/api/badge?u=member&badge=' + b)).body;
    assert.deepEqual(await got('hoarder'), { items: [] });
    assert.deepEqual(await got('regular'), { items: [] });
    for (const b of ['beloved', 'crowd-pleaser']) assert.deepEqual(await got(b), { items: [{ name: 'a', href: '/c/a' }] });
  }
  const own = async b => (await call('member', '/api/badge?u=member&badge=' + b)).body;
  assert.deepEqual(await own('hoarder'), { items: [{ name: 'secret', href: '/c/secret' }], n: 1, next: { level: 'silver', n: 25 } });
  assert.deepEqual(await own('beloved'), { items: [{ name: 'a', href: '/c/a', note: '1 person' }], n: 1, next: { level: 'silver', n: 50 } });
  assert.deepEqual((await own('crowd-pleaser')).items, [{ name: 'a', href: '/c/a', note: '1,234 views' }]);
  assert.deepEqual(await own('regular'), { items: [], n: 0, next: { level: 'silver', n: 25 } });
});

test('a page whose credit they disowned is left off the public card', async t => {
  const { f, char, award, call } = await auto(t);
  char('mine', 2); char('moll', 2, { creditUnlinked: true });
  f.db.prepare("UPDATE characters SET creator=CASE slug WHEN 'moll' THEN 'Moll' ELSE 'member' END").run();
  await award({ badge: 'town-square' });
  assert.deepEqual((await call(null, '/api/badge?u=member&badge=town-square')).body.items.map(i => i.name), ['mine']);
  assert.equal((await call('member', '/api/badge?u=member&badge=town-square')).body.items.length, 2);
});

test('every automatic badge has a card that agrees with its count', async t => {
  const { f, char, script, log, admin, call, sweep } = await auto(t);
  const { AUTO_BADGES } = await import('../../worker/badges.js');
  char('a', 2, { ...DONE, curata: true, jinxes: [{ slug: 'x', name: 'x', text: 'No.' }] });
  char('trav', 2, { team: 'traveller', art: 'art/t.png', artAlt: 'art/t-alt.png', artAlt2: 'art/t-alt2.png' }); char('dem', 2, { team: 'demon' });
  char('x', 3);
  script('s', 2, { characters: ['a'], theme: { accent: '#ff0000' } }); script('o', 3, { characters: ['a'] });
  f.db.prepare("INSERT INTO collections(slug,display_name,owner_id,data,status) VALUES('The C','The C',2,?,'published')").run(JSON.stringify({ id: 'the-c', displayName: 'The C' }));
  f.db.prepare("INSERT INTO settings(key,value) VALUES('starlit_uploaders',?)").run(JSON.stringify([{ id: 2, username: 'member' }]));
  await call('member', '/api/wiki-page', { title: 'A guide', body: 'Words.', parentType: 'article', status: 'published' });
  for (const [type, slug] of [['character', 'x'], ['wikipage', 'a-guide']]) { await call('member', '/api/comments', { type, slug, body: 'Hello', agree: true }); }
  await call('other', '/api/comments', { type: 'character', slug: 'a', body: 'Hello', agree: true });
  log(2, 'update', 'character', 'x'); log(2, 'update', 'character', 'x', '2026-01-02');
  await call('member', '/api/suggestions?inbox=1'); await f.settle(); await sweep(true);
  f.db.prepare("INSERT INTO badge_counts VALUES(2,'tagger','x',1),(2,'necromancer','character x',1)").run();
  const want = {
    almanac: ['a'], 'full-bag': ['Townsfolk', 'Demon', 'Traveller'], 'town-square': ['a'], 'demon-lord': ['dem'], 'two-faced': ['trav'], wordsmith: ['a'],
    scriptwriter: ['s'], showman: ['s'], teensy: ['s'], collector: ['The C'], scholar: ['A guide'], editor: ['x'], gallerist: ['Starlit Gallery'], curata: ['a'],
    'helping-hand': ['x'], tagger: ['x'], matchmaker: ['x'], ensemble: ['o'], chatterbox: ['A guide', 'x'], 'talk-of-the-town': ['a'], necromancer: ['x']
  };
  for (const b of AUTO_BADGES) {
    await admin({ action: 'award', username: 'member', badge: b.id, level: b.steps.bronze ? 'bronze' : 'gold' });
    const res = await call(null, '/api/badge?u=member&badge=' + b.id);
    assert.equal(res.status, 200, b.id);
    assert.deepEqual(res.body.items.map(i => i.name).sort(), (want[b.id] || []).sort(), b.id);
  }
  assert.equal((await call(null, '/api/badge?u=member&badge=editor')).body.items[0].note, '2 edits');
  assert.equal((await call(null, '/api/badge?u=member&badge=collector')).body.items[0].href, '/collection/the-c');
});
