import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './worker-fixture.mjs';

// Linking a creator name to an account hands it the name's unowned pages
// (claimCreditedPages in worker.js).

const cookie = id => ({ Cookie: 'botc_session=user-' + id });
function setup(f) {
  for (const [id, name, admin] of [[1, 'admin', 1], [2, 'tir-far', 0], [3, 'luis', 0]]) {
    f.db.prepare("INSERT INTO users(id,username,password_hash,is_admin,display_name) VALUES(?,?,'',?,?)")
      .run(id, name, admin, admin ? 'DJ_DJ_DJ' : name);
    f.state.sessions.set('sess:user-' + id, { userId: id, username: name, isAdmin: !!admin });
  }
}
const own = (f, table, slug, id) => f.db.prepare(`UPDATE ${table} SET owner_id=? WHERE slug=?`).run(id, slug);
const owner = (f, table, slug) => f.db.prepare(`SELECT owner_id AS o FROM ${table} WHERE slug=?`).get(slug).o;
const link = (f, body, id = 1) => f.request('/api/admin/creator-alias', { method: 'POST',
  headers: { ...cookie(id), 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

test('linking a name hands over its unowned and admin-owned pages, and nobody else\'s', async t => {
  const f = await fixture(); t.after(() => f.finish()); setup(f);
  const char = (slug, creator, by) => {
    f.insert('characters', slug, { name: slug, team: 'minion', ability: 'x', creator });
    f.db.prepare('UPDATE characters SET creator=? WHERE slug=?').run(creator, slug);
    if (by) own(f, 'characters', slug, by);
  };
  char('free', 'Ólafur');                 // an accent SQL's lower() cannot fold
  char('imported', 'Ólafur', 1);
  char('shared', 'Saki, Ólafur');
  char('members', 'Ólafur, Luis', 3);
  char('with-dj', 'DJ_DJ_DJ, Ólafur', 1); // the admin's own page
  char('other', 'Ólafur Jónsson');        // a different name
  f.insert('scripts', 'ss', { name: 'SS', author: 'Ólafur', characters: ['stranger'] });
  f.db.prepare("UPDATE scripts SET author='Ólafur' WHERE slug='ss'").run();
  char('stranger', 'Somebody');
  f.insert('collections', 'Legacy Name', { id: 'legacy-name', displayName: 'CC', author: 'ólafur' });
  await f.hooks.ensurePagesTable(f.env);
  const page = (slug, parent, by) => f.db.prepare(
    "INSERT INTO pages (slug,title,parent_type,parent_slug,owner_id,data,status) VALUES (?,?,'collection',?,?,'{}','published')"
  ).run(slug, slug, parent, by);
  page('rules', 'legacy-name', 1); page('members-page', 'legacy-name', 3);

  assert.equal((await link(f, { name: 'Ólafur', username: 'tir-far' }, 2)).status, 403);
  assert.equal(owner(f, 'characters', 'free'), null);

  const body = await (await link(f, { name: 'Ólafur', username: 'tir-far' })).json();
  assert.deepEqual(body.claimed, { characters: 3, scripts: 1, collections: 1, pages: 1, held: 2, failed: 0 });
  for (const s of ['free', 'imported', 'shared']) assert.equal(owner(f, 'characters', s), 2, s);
  assert.equal(owner(f, 'characters', 'members'), 3);
  assert.equal(owner(f, 'characters', 'with-dj'), 1);
  assert.equal(owner(f, 'characters', 'other'), null);
  assert.equal(owner(f, 'characters', 'stranger'), null);
  assert.equal(owner(f, 'scripts', 'ss'), 2);
  assert.equal(owner(f, 'collections', 'Legacy Name'), 2);
  assert.equal(owner(f, 'pages', 'rules'), 2);
  assert.equal(owner(f, 'pages', 'members-page'), 3);

  // Linking again moves nothing more, and unlinking takes nothing back.
  const again = await (await link(f, { name: 'Ólafur', username: 'tir-far' })).json();
  assert.equal(again.claimed.characters + again.claimed.scripts + again.claimed.collections, 0);
  await link(f, { name: 'Ólafur', clear: true });
  assert.equal(owner(f, 'characters', 'free'), 2);
});

test('a name with more pages than one statement can bind is handed over whole', async t => {
  const f = await fixture(); t.after(() => f.finish()); setup(f);
  for (let i = 0; i < 230; i++) f.insert('characters', 'c' + i, { name: 'c' + i, team: 'demon', ability: 'x', creator: 'Many' });
  f.db.prepare("UPDATE characters SET creator='Many'").run();
  const body = await (await link(f, { name: 'many', username: 'luis' })).json();
  assert.equal(body.claimed.characters, 230);
  assert.equal(body.claimed.failed, 0);
});
