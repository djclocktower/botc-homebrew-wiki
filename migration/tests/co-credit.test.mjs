import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './worker-fixture.mjs';

async function json(res) {
  const text = await res.text();
  try { return JSON.parse(text); } catch { throw new Error(res.status + ' ' + text); }
}
const complete = { team: 'townsfolk', ability: 'Does a thing.', art: 'art/x.png', tags: 'Information' };
function char(f, slug, creator, owner) {
  f.db.prepare(`INSERT INTO characters(slug,name,team,creator,owner_id,data,status,url_slug)
    VALUES(?,?,?,?,?,?,'published',?)`)
    .run(slug, slug, 'townsfolk', creator, owner, JSON.stringify({ name: slug, creator, ...complete }), 'x/' + slug);
}

// Modmail #31: crediting a second person on one of your pages made your
// profile claim their name and list every page they had made.
test('a co-credit does not hand the other name to the page owner', async t => {
  const f = await fixture(); t.after(() => f.finish());
  f.db.prepare("INSERT INTO users(id,username,password_hash) VALUES(2,'gob','')").run();
  f.db.prepare("INSERT INTO users(id,username,password_hash) VALUES(3,'quest','')").run();
  char(f, 'g1', 'Gob', 2);
  char(f, 'shared', 'Gob, Quest', 2);   // Gob's page, crediting Quest too
  char(f, 'q1', 'Quest', 3);
  char(f, 'q2', 'Quest', 3);

  const gob = await json(await f.request('/api/user?u=gob'));
  assert.deepEqual(gob.profile.creatorNames, ['gob']);
  assert.deepEqual(gob.characters.map(c => c.slug).sort(), ['g1', 'shared']);

  const quest = await json(await f.request('/api/user?u=quest'));
  assert.deepEqual(quest.profile.creatorNames, ['quest']);
  assert.deepEqual(quest.characters.map(c => c.slug).sort(), ['q1', 'q2', 'shared']);

  // The redirect and the profile agree on who the name belongs to.
  const r = await f.request('/author?a=Quest', { redirect: 'manual' });
  assert.equal(r.status, 302);
  assert.match(r.headers.get('location'), /\/u\/quest$/);
});

test('a co-credited name nobody else holds still belongs to the page owner', async t => {
  const f = await fixture(); t.after(() => f.finish());
  f.db.prepare("INSERT INTO users(id,username,password_hash) VALUES(2,'gob','')").run();
  char(f, 'shared', 'Gob, Wanderer', 2);
  const gob = await json(await f.request('/api/user?u=gob'));
  assert.deepEqual(gob.profile.creatorNames.sort(), ['gob', 'wanderer']);
});
