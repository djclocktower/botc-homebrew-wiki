import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './worker-fixture.mjs';

// GET /api/user, the whole data request of a creator's page: how many reads it
// makes, how many of them wait for another, and what a failed one hides.
async function site(t) {
  const f = await fixture(); t.after(() => f.finish());
  for (const [id, name, admin] of [[1, 'boss', 1], [2, 'maker', 0], [3, 'reader', 0]]) {
    f.db.prepare("INSERT INTO users(id,username,password_hash,is_admin) VALUES(?,?,'x',?)").run(id, name, admin);
  }
  f.insert('collections', 'set', { id: 'set', displayName: 'Set', author: 'Maker' });
  f.insert('scripts', 'live', { name: 'Live', author: 'Maker' });
  f.insert('scripts', 'hidden', { name: 'Hidden', author: 'Maker' }, 'draft');
  await f.hooks.ensurePagesTable(f.env);
  let n = 0;
  const page = (type, parent, owner = 2) => {
    const slug = 'p' + String(++n).padStart(2, '0');
    f.db.prepare("INSERT INTO pages(slug,title,parent_type,parent_slug,author,owner_id,data,status,updated_at) VALUES(?,?,?,?,'Maker',?,'{}','published',?)")
      .run(slug, slug, type, parent, owner, '2026-10-' + String(60 - n).slice(-2) + ' 00:00:00');
    return slug;
  };
  const shown = [];
  for (let i = 0; i < 6; i++) {
    shown.push(page('collection', 'set'), page('script', 'live'));
    page('script', 'hidden');
  }
  shown.push(page('article', ''));
  page('article', '', 3);   // filed under Maker's name by somebody else
  const ask = async (who, q = 'u=maker') => {
    if (who) f.state.sessions.set('sess:s' + who, { userId: who, username: 'x' });
    const r = await f.request('/api/user?' + q, { headers: who ? { Cookie: 'botc_session=s' + who } : {} });
    return JSON.parse(await r.text());
  };
  const slugs = body => body.pages.map(p => p.slug);
  return { f, ask, slugs, shown };
}
const parentReads = f => f.calls.filter(c => /FROM scripts WHERE slug=\?|FROM collections\s+WHERE slug=\?1/.test(c.sql)).length;

test('each set is read once however many of its pages the creator wrote', async t => {
  const { f, ask, slugs, shown } = await site(t);
  for (const who of [0, 1, 2, 3]) {
    f.calls.length = 0;
    const body = await ask(who);
    assert.deepEqual(slugs(body), shown, 'same pages, newest first, for ' + who);
    assert.equal(parentReads(f), 3, 'one read for each of the three sets, for ' + who);
    assert.equal(!!body.drafts, who === 1 || who === 2, 'drafts only for the owner and admins');
  }
});

test('reads that do not need each other go out together', async t => {
  const { f, ask } = await site(t);
  await ask(3);
  // Nothing is answered until everything that can be asked has been.
  let waiting = [], rounds = 0, done = false;
  f.state.intercept = ({ value }) => new Promise(r => waiting.push(() => r(value)));
  const answer = ask(3).finally(() => { done = true; });
  while (!done) {
    for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r));
    if (waiting.length) { rounds++; waiting.splice(0).forEach(go => go()); }
  }
  f.state.intercept = null;
  await answer;
  // The session, the account, its names (two rounds), its pages, their sets.
  assert.ok(rounds <= 6, rounds + ' rounds of reads');
});

test('a failed read of a set hides one page, not every page on that set', async t => {
  const { f, ask, slugs, shown } = await site(t);
  let left = 1;
  f.state.intercept = ({ sql, value }) => {
    if (left && /FROM scripts WHERE slug=\?/.test(sql)) { left--; throw new Error('D1 down'); }
    return value;
  };
  assert.deepEqual(slugs(await ask(3)), shown.filter(s => s !== shown[1]));
});

test('a failed read of the badges or the pages is shown without them and not kept', async t => {
  const { f, ask, slugs, shown } = await site(t);
  // The tables have to be there: "no such table" reads as "no badges yet".
  f.db.exec('CREATE TABLE badges (id TEXT, name TEXT, about TEXT, bronze TEXT, silver TEXT, gold TEXT)');
  f.db.exec('CREATE TABLE badge_awards (user_id INTEGER, badge_id TEXT, level INTEGER, reason TEXT, hidden INTEGER, awarded_at TEXT)');
  for (const what of [/badge_awards/, /parent_type, parent_slug, author/]) {
    f.state.intercept = ({ sql, value }) => { if (what.test(sql)) throw new Error('D1 down'); return value; };
    const body = await ask(0);
    f.state.intercept = null;
    await f.settle();
    assert.equal(body.profile.username, 'maker');
    assert.equal([...f.cache.keys()].filter(k => k.includes('/user.json')).length, 0);
  }
  assert.deepEqual(slugs(await ask(0)), shown);
});
