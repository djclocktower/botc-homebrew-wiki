import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fixture } from './worker-fixture.mjs';

/* The server half of the 2026-12 audit. Accounts 1 and 2 are members, 9 is an
   admin. */

const head = id => ({ Cookie: 'botc_session=user-' + id });
const as = id => ({ headers: head(id) });
const post = (f, id, path, body) => f.request(path, {
  method: 'POST', headers: { ...head(id), 'Content-Type': 'application/json' },
  body: typeof body === 'string' ? body : JSON.stringify(body)
});
async function setup(t) {
  const f = await fixture();
  t.after(() => f.finish());
  for (const id of [1, 2, 9]) {
    f.db.prepare("INSERT INTO users(id,username,password_hash,is_admin) VALUES(?,?,'',?)").run(id, 'user-' + id, id === 9 ? 1 : 0);
    f.state.sessions.set('sess:user-' + id, { userId: id, username: 'user-' + id, isAdmin: id === 9 });
  }
  return f;
}
const own = (f, table, slug, id) => f.db.prepare(`UPDATE ${table} SET owner_id=? WHERE slug=?`).run(id, slug);
const get = (f, sql, ...v) => f.db.prepare(sql).get(...v);
const dataOf = (f, table, slug) => JSON.parse(get(f, `SELECT data FROM ${table} WHERE slug=?`, slug).data);
const char = (slug, extra = {}) => ({ slug, name: slug, team: 'townsfolk', ability: 'Does a thing.', art: 'art/' + slug + '.png', ...extra });
const quiet = async fn => { const e = console.error; console.error = () => {}; try { return await fn(); } finally { console.error = e; } };
const png = 'data:image/png;base64,' + Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(200, 1)]).toString('base64');
function bucket(f) {
  const objects = new Map();
  f.env.ART = {
    objects,
    async put(key, body, o) { objects.set(key, { key, etag: 'e' + objects.size, customMetadata: (o && o.customMetadata) || {} }); return objects.get(key); },
    async head(key) { return objects.get(key) || null; },
    async get(key) { return objects.get(key) || null; },
    async delete(keys) { for (const k of [].concat(keys)) objects.delete(k); },
    async list({ prefix }) { return { objects: [...objects.values()].filter(o => o.key.startsWith(prefix)), truncated: false }; }
  };
  return objects;
}
async function article(f, id, body) {
  const r = await post(f, id, '/api/wiki-page', { parentType: 'article', status: 'published', body: 'Words.', ...body });
  return { status: r.status, body: await r.json() };
}

test('the test database refuses what D1 refuses', async t => {
  const f = await setup(t);
  await assert.rejects(() => f.env.DB.prepare('SELECT 1 WHERE ? LIKE ?').bind('x', '%' + 'a'.repeat(60)).all());
  await assert.rejects(() => f.env.DB.prepare('SELECT ' + new Array(101).fill('?').join(',')).bind(...new Array(101).fill(1)).all());
  assert.equal(f.state.d1Refused.length, 2);
  f.state.d1Refused.length = 0;
});

/* ---- images ---- */
test('a long page name does not get in the way of any page\'s images', async t => {
  const f = await setup(t);
  bucket(f);
  assert.equal((await article(f, 1, { title: 'A page whose title goes on and on for a good deal longer than most' })).status, 200);
  assert.equal((await article(f, 1, { title: 'My' })).body.slug, 'my');
  assert.equal((await article(f, 2, { title: 'My Page' })).body.slug, 'my-page');
  const up = async (id, key) => (await post(f, id, '/api/upload', { key, data: png })).status;
  assert.equal(await up(1, 'pages/my-header.png'), 200);
  assert.equal(await up(2, 'pages/my-page-header.png'), 200, 'a neighbour whose name is shorter is not asked');
  assert.equal(await up(1, 'pages/my-page-header.png'), 403);
});

test('replacing the art of a page with a very long name still refreshes the page', async t => {
  const f = await setup(t);
  bucket(f);
  const old = 'art/' + 'a-very-long-old-file-name-'.repeat(3) + 'x.png';
  f.insert('characters', 'long-one', char('long-one', { art: old }));
  await post(f, 9, '/api/upload', { key: old, data: png });
  assert.notEqual(get(f, "SELECT updated_at u FROM characters WHERE slug='long-one'").u, '2026-09-09 00:00:00');
});

/* ---- addresses ---- */
test('a deleted character does not hold its address, and the sweep takes the number off', async t => {
  const f = await setup(t);
  const c = extra => char('x', { appearsIn: 'Test Set', tags: 'Information', ...extra });
  await post(f, 1, '/api/character', c({ slug: 'priest', name: 'Priest' }));
  await post(f, 1, '/api/character', c({ slug: 'priest-b', name: 'Priest' }));
  assert.equal(get(f, "SELECT url_slug u FROM characters WHERE slug='priest-b'").u, 'test-set/priest-2');
  await post(f, 1, '/api/delete', { type: 'character', slug: 'priest' });
  const r = await (await post(f, 9, '/api/admin/nest-urls', { dryRun: false })).json();
  assert.ok(r.ok);
  assert.equal(get(f, "SELECT url_slug u FROM characters WHERE slug='priest-b'").u, 'test-set/priest');
  const moved = await f.request('/c/test-set/priest-2');
  assert.equal(moved.status, 301);
  assert.match(moved.headers.get('Location'), /\/c\/test-set\/priest$/);
  await post(f, 9, '/api/admin/restore', { type: 'character', slug: 'priest' });
  // -2 forwards to the page that had it, so the restored one is numbered on.
  assert.equal(get(f, "SELECT url_slug u FROM characters WHERE slug='priest'").u, 'test-set/priest-3');
});

test('a restored page takes its custom address back only while it is free', async t => {
  const f = await setup(t);
  const objects = bucket(f);
  const made = await article(f, 1, { title: 'Guide', customUrl: 'the-guide' });
  assert.equal(made.body.customUrl, 'the-guide');
  const row = get(f, "SELECT * FROM pages WHERE slug='guide'");
  const backup = { user: { id: 1, username: 'user-1' }, characters: [], scripts: [], collections: [], pages: [row] };
  objects.set('account-backups/1-1.json', { key: 'account-backups/1-1.json', async json() { return backup; }, async text() { return JSON.stringify(backup); } });
  const restore = async () => (await post(f, 9, '/api/admin/restore-account', { key: 'account-backups/1-1.json', username: 'user-1' })).json();
  f.db.exec("DELETE FROM pages");
  assert.equal((await restore()).restored.length, 1);
  assert.equal((await f.request('/p/the-guide')).status, 200);
  f.db.exec("DELETE FROM pages");
  await article(f, 2, { title: 'Other', customUrl: 'the-guide' });
  assert.equal((await restore()).restored.length, 1);
  assert.equal(dataOf(f, 'pages', 'guide').customUrl, undefined);
  assert.equal((await f.request('/p/guide')).status, 200);
});

/* ---- saving ---- */
test('a save that is not JSON, or has fields of the wrong kind, is handled', async t => {
  const f = await setup(t);
  for (const path of ['/api/character', '/api/script', '/api/collection', '/api/wiki-page']) {
    assert.equal((await post(f, 1, path, '{"slug":')).status, 400, path);
  }
  const r = await post(f, 1, '/api/character', '{"slug":"odd","name":"Odd","team":"townsfolk","ability":"Half a letter \\ud83d here.",' +
    '"art":"art/odd.png","tags":["Information","Death"],"creator":{"a":1},"quote":12,"summaryBullets":"One line","reminders":[1,{"a":2},"Seen"],' +
    '"callout":"A note","firstNight":{"x":1},"customBoxes":[null,{"title":3,"content":"Text"}],"image":[1,"https://example.com/a.png"]}');
  assert.equal(r.status, 200);
  const d = dataOf(f, 'characters', 'odd');
  assert.equal(d.tags, 'Information, Death');
  assert.equal(d.creator, undefined);
  assert.equal(d.quote, '12');
  assert.deepEqual(d.summaryBullets, ['One line']);
  assert.deepEqual(d.reminders, ['1', 'Seen']);
  assert.equal(d.callout, 'A note');
  assert.equal(d.firstNight, undefined);
  assert.deepEqual(d.customBoxes, [{ title: '3', content: 'Text' }]);
  assert.deepEqual(d.image, ['https://example.com/a.png']);
  assert.ok(d.ability.isWellFormed());
});

test('text over its limit is refused with the field named, never cut', async t => {
  const f = await setup(t);
  const long = n => 'x'.repeat(n);
  const cases = [
    ['/api/script', { slug: 's', name: 'S', author: 'a', synopsis: long(4001) }, 'synopsis', 4000],
    ['/api/script', { slug: 's', name: 'S', author: 'a', customJson: '[' + long(100000) + ']' }, 'customJson', 100000],
    ['/api/script', { slug: 's', name: 'S', author: 'a', customBoxes: [{ title: 'Lore', content: long(4001) }] }, 'customBoxes', 4000],
    ['/api/collection', { id: 'c', displayName: 'C', gameplay: long(4001) }, 'gameplay', 4000],
    ['/api/wiki-page', { parentType: 'article', title: 'T', body: long(60001) }, 'body', 60000]
  ];
  for (const [path, body, field, max] of cases) {
    const r = await post(f, 1, path, body), j = await r.json();
    assert.equal(r.status, 400, path);
    assert.deepEqual([j.field, j.max], [field, max]);
  }
  assert.equal(get(f, 'SELECT COUNT(*) n FROM scripts').n, 0);
  assert.equal((await post(f, 1, '/api/script', { slug: 's', name: 'S', author: 'a', synopsis: long(4000) })).status, 200);
});

test('wiki pages: a stale save is refused, and two of one title are two pages', async t => {
  const f = await setup(t);
  const made = await article(f, 1, { title: 'Notes' });
  assert.ok(made.body.updatedAt);
  f.db.exec("UPDATE pages SET updated_at='2026-01-01 00:00:00' WHERE slug='notes'");
  const stale = await article(f, 1, { slug: 'notes', title: 'Notes', body: 'Mine.', baseUpdatedAt: made.body.updatedAt });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.conflict, true);
  const fresh = await article(f, 1, { slug: 'notes', title: 'Notes', body: 'Mine.', baseUpdatedAt: '2026-01-01 00:00:00' });
  assert.equal(fresh.status, 200);
  // Two creates at once: neither may write over the other.
  const both = await Promise.all([article(f, 1, { title: 'Twin', body: 'First.' }), article(f, 2, { title: 'Twin', body: 'Second.' })]);
  const ok = both.filter(r => r.status === 200);
  assert.ok(ok.length >= 1);
  assert.equal(get(f, "SELECT COUNT(*) n FROM pages WHERE title='Twin'").n, ok.length);
  // A read that fails is not a free address.
  f.state.intercept = ({ sql, value }) => { if (/SELECT 1 FROM pages WHERE slug/.test(sql)) throw new Error('blip'); return value; };
  assert.equal((await article(f, 1, { title: 'Notes' })).status, 503);
  f.state.intercept = null;
});

test('a guest cannot move a page onto or off a set that decides who may edit it', async t => {
  const f = await setup(t);
  f.insert('collections', 'open-set', { id: 'open-set', displayName: 'Open Set', match: ['openset'], publicEdit: 'all' });
  own(f, 'collections', 'open-set', 1);
  f.insert('characters', 'lent', char('lent', { appearsIn: 'Open Set', publicEdit: 'closed' }));
  own(f, 'characters', 'lent', 1);
  assert.equal((await post(f, 2, '/api/character', char('lent', { appearsIn: 'Elsewhere', lede: 'New.' }))).status, 200);
  const d = dataOf(f, 'characters', 'lent');
  assert.equal(d.appearsIn, 'Open Set');
  assert.equal(d.lede, 'New.');
});

/* ---- messages and moderation ---- */
test('old conversations are deleted by their last message, with their replies', async t => {
  const f = await setup(t);
  await f.request('/api/account', as(1));
  await post(f, 1, '/api/contact', { category: 'other', message: 'Hello there.', body: 'Hello there.' });
  f.db.exec("DELETE FROM messages");
  const add = (id, ts, last) => f.db.prepare("INSERT INTO messages(id,ts,body,status,last_at) VALUES(?,?,'x','resolved',?)").run(id, ts, last);
  add(1, '2020-01-01 00:00:00', null);
  add(2, '2020-01-01 00:00:00', '2999-01-01 00:00:00');
  for (const m of [1, 2, 77]) f.db.prepare("INSERT INTO modmail_replies(message_id,body) VALUES(?,'r')").run(m);
  bucket(f);
  const waits = [];
  await quiet(async () => { const log = console.log; console.log = () => {}; try {
    await f.default.scheduled({}, f.env, { waitUntil: p => waits.push(p) }); await Promise.all(waits);
  } finally { console.log = log; } });
  assert.deepEqual(f.db.prepare('SELECT id FROM messages').all().map(r => r.id), [2]);
  assert.deepEqual(f.db.prepare('SELECT message_id m FROM modmail_replies').all().map(r => r.m), [2]);
});

test('a reported conversation is readable until the report is closed', async t => {
  const f = await setup(t);
  await post(f, 1, '/api/messages/send', { to: 'user-2', body: 'Something reportable.' });
  assert.equal(get(f, 'SELECT COUNT(*) n FROM dms').n, 1);
  await post(f, 2, '/api/messages/report', { with: 'user-1', reason: 'This' });
  for (const [me, them] of [[1, 'user-2'], [2, 'user-1']]) await post(f, me, '/api/messages/delete', { with: them });
  const thread = await (await f.request('/api/admin/dm-thread?a=user-1&b=user-2', as(9))).json();
  assert.equal(thread.messages.length, 1);
  await post(f, 9, '/api/admin/dm-report', { id: get(f, 'SELECT id FROM dm_reports').id, action: 'resolve' });
  assert.equal(get(f, 'SELECT COUNT(*) n FROM dms').n, 0);
});

test('a message from an account that is gone is not counted as unread', async t => {
  const f = await setup(t);
  await post(f, 1, '/api/messages/send', { to: 'user-2', body: 'Hi.' });
  assert.equal((await (await f.request('/api/me', as(2))).json()).unreadMessages, 1);
  f.db.exec('PRAGMA foreign_keys=OFF; DELETE FROM users WHERE id=1');
  assert.equal((await (await f.request('/api/me', as(2))).json()).unreadMessages, 0);
});

test('banning an account and its pages takes its articles down too', async t => {
  const f = await setup(t);
  await article(f, 1, { title: 'Theirs' });
  assert.equal((await f.request('/p/theirs')).status, 200);
  const r = await (await post(f, 9, '/api/admin/user', { username: 'user-1', id: 1, action: 'ban-purge' })).json();
  assert.equal(r.counts && r.counts.wikipage, 1, JSON.stringify(r));
  assert.equal((await f.request('/p/theirs')).status, 404);
});

/* ---- jinxes ---- */
test('a jinx edit finds the entry it is about, and a shared pair shows once', async t => {
  const f = await setup(t);
  // A page here called Imp, and the official Imp: two different targets.
  f.insert('characters', 'imp', char('imp', { name: 'Imp', ability: 'Not the official one.' }));
  f.insert('characters', 'mine', char('mine', { name: 'Mine', jinxes: [{ name: 'Imp', id: 'imp', text: 'Official rule.' }] }));
  own(f, 'characters', 'mine', 1);
  await post(f, 1, '/api/jinx', { from: 'mine', toSlug: 'imp', text: 'Ours.' });
  assert.deepEqual(dataOf(f, 'characters', 'mine').jinxes.map(j => j.text), ['Official rule.', 'Ours.']);
  await post(f, 1, '/api/jinx', { from: 'mine', toId: 'imp', remove: true });
  assert.deepEqual(dataOf(f, 'characters', 'mine').jinxes.map(j => j.text), ['Ours.']);

  // Both pages declare the pair, one by an importer's longer id.
  const set = { appearsIn: 'The Bootleggers Anthology' };
  f.insert('characters', 'huli-jing-x', char('huli-jing-x', { name: 'Huli Jing X', ...set,
    jinxes: [{ id: 'changeling_the_bootleggers_anthology', name: 'Changeling', text: 'From here.' }] }));
  f.insert('characters', 'changeling-ba', char('changeling-ba', { name: 'Changeling', ...set,
    jinxes: [{ slug: 'huli-jing-x', name: 'Huli Jing X', text: 'From there.' }] }));
  await f.hooks.bumpContentVersion(f.env);
  const html = await (await f.request('/c/test-set/huli-jing-x')).text();
  assert.match(html, /From here\./);
  assert.doesNotMatch(html, /From there\./);
});

/* ---- reading ---- */
test('HEAD answers what GET answers, without a body or a view', async t => {
  const f = await setup(t);
  f.insert('characters', 'seen', char('seen'));
  const h = { headers: { 'User-Agent': 'Mozilla/5.0 (test)' } };
  for (const path of ['/c/test-set/seen', '/sitemap.xml', '/all-characters', '/']) {
    const r = await f.request(path, { method: 'HEAD', ...h });
    assert.equal(r.status, 200, path);
    assert.equal(await r.text(), '');
  }
  assert.equal((await f.request('/c/test-set/nope', { method: 'HEAD', ...h })).status, 404);
  await Promise.all(f.background);
  const views = () => { try { return get(f, 'SELECT COALESCE(SUM(n),0) n FROM page_views').n; } catch { return 0; } };
  assert.equal(views(), 0);
  await f.request('/c/test-set/seen', h);
  await Promise.all(f.background);
  assert.equal(views(), 1);
});

test('a character list built while the collections cannot be read is not kept', async t => {
  const f = await setup(t);
  f.insert('collections', 'prize', { id: 'prize', displayName: 'Prize', curata: true, include: ['lucky'] });
  f.insert('characters', 'lucky', char('lucky'));
  f.state.intercept = ({ sql, value }) => { if (/FROM collections/.test(sql)) throw new Error('blip'); return value; };
  const bad = await f.request('/characters.json?fields=grid');
  assert.equal(bad.status, 200);
  assert.equal((await bad.json()).length, 1);
  assert.equal(bad.headers.get('ETag'), null);
  f.state.intercept = null;
  const good = await f.request('/characters.json?fields=grid');
  assert.ok(good.headers.get('ETag'));
  assert.equal((await good.json())[0].curata, true);
});

test('a page saved while it was being drawn is not stored as it was', async t => {
  const f = await setup(t);
  f.insert('scripts', 'racing', { slug: 'racing', name: 'Racing', author: 'a', synopsis: 'Before.', characters: [] });
  // The row is read beside the version, and the save lands between the two.
  let done = false;
  f.state.intercept = async ({ sql, value }) => {
    if (!done && /AS scopes/.test(sql)) {
      done = true;
      await new Promise(r => setTimeout(r, 5));
      f.db.prepare("UPDATE scripts SET data=?, updated_at='2026-12-01 00:00:00' WHERE slug='racing'")
        .run(JSON.stringify({ slug: 'racing', name: 'Racing', author: 'a', synopsis: 'After.', characters: [] }));
    }
    return value;
  };
  await f.request('/s/racing');
  await Promise.all(f.background);
  f.state.intercept = null;
  const html = await (await f.request('/s/racing')).text();
  assert.match(html, /After\./);
  assert.doesNotMatch(html, /Before\./);
});

test('/random never lands on a page that is not public', async t => {
  const f = await setup(t);
  f.insert('characters', 'hidden', char('hidden'), 'draft');
  f.state.intercept = ({ sql, value }) => { if (/status='published'/.test(sql)) throw new Error('blip'); return value; };
  const r = await f.request('/random');
  f.state.intercept = null;
  assert.equal(new URL(r.headers.get('Location')).pathname, '/all-characters');
});

test('a creator with more names than one query can hold still has a page', async t => {
  const f = await setup(t);
  for (let i = 0; i < 120; i++) {
    f.insert('characters', 'c' + i, char('c' + i, { creator: 'name' + i }));
    f.db.prepare('UPDATE characters SET owner_id=1, creator=? WHERE slug=?').run('name' + i, 'c' + i);
  }
  const d = await (await f.request('/api/user?u=user-1')).json();
  assert.equal(d.characters.length, 120);
  assert.equal(d.characters.find(c => c.slug === 'c7').page, 'c/test-set/c7');
  assert.ok(d.characters[0].v);
});

test('a gallery\'s text can be emptied, and left out it is the original', async t => {
  const f = await setup(t);
  bucket(f);
  const save = async page => (await (await post(f, 9, '/api/starlit', { action: 'page', page })).json()).page;
  assert.deepEqual(await save({ synopsis: '', intro: 'Hello', credits: '' }), { synopsis: '', intro: 'Hello' });
  assert.equal(await save(null), null);
});

test('one statement about Discord pictures: a wiki upload always wins', async () => {
  const src = await readFile(new URL('../../worker/worker.js', import.meta.url), 'utf8');
  assert.equal((src.match(/avatar_url=\$\{DISCORD_AVATAR_SQL\}/g) || []).length, 3);
  assert.doesNotMatch(src, /avatar_url=COALESCE/);
});
