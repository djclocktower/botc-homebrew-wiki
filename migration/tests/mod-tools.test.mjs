import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './worker-fixture.mjs';

/* Dashboard: the Stats tab, a member's record, notes, and Remove all comments. */

const as = id => ({ headers: { Cookie: 'botc_session=user-' + id } });
const post = (id, body) => ({
  method: 'POST',
  headers: { Cookie: 'botc_session=user-' + id, 'Content-Type': 'application/json' },
  body: JSON.stringify(body)
});
async function wiki(t) {
  const f = await fixture();
  t.after(() => f.finish());
  for (const id of [1, 2, 9]) {
    f.db.prepare("INSERT INTO users(id,username,password_hash,is_admin) VALUES(?,?,'',?)").run(id, 'user-' + id, id === 9 ? 1 : 0);
    f.state.sessions.set('sess:user-' + id, { userId: id, username: 'user-' + id, isAdmin: id === 9 });
  }
  f.db.prepare("UPDATE users SET created_at=datetime('now','-10 day') WHERE id=2").run();
  f.insert('characters', 'pub', { slug: 'pub', name: 'Pub', team: 'townsfolk' });
  f.insert('characters', 'wip', { slug: 'wip', name: 'Wip', team: 'townsfolk' }, 'draft');
  f.db.prepare('UPDATE characters SET owner_id=1').run();
  return f;
}
const comment = async (f, id, body, parentId) => {
  const r = await f.request('/api/comments', post(id, { type: 'character', slug: 'pub', body, parentId, agree: true }));
  assert.equal(r.status, 200, await r.clone().text());
};
const get = async (f, path) => (await f.request(path, as(9))).json();

test('stats: members and activity, with tables that do not exist yet read as none', async t => {
  const f = await wiki(t);
  let d = await get(f, '/api/admin/stats');
  assert.deepEqual([d.members.total, d.members.newDay, d.members.newWeek, d.members.newMonth], [3, 2, 2, 3]);
  assert.deepEqual([d.members.published, d.members.banned, d.members.activeMonth], [1, 0, 0]);
  assert.deepEqual([d.activity.pages, d.activity.drafts, d.activity.comments, d.activity.favorites], [1, 1, 0, 0]);
  await comment(f, 2, 'hello');
  d = await get(f, '/api/admin/stats');
  assert.deepEqual([d.members.activeDay, d.activity.comments, d.activity.commentsMonth], [1, 1, 1]);
});

test('member record: counts, notes the member never sees, and every comment off at once', async t => {
  const f = await wiki(t);
  await comment(f, 2, 'first');
  const top = f.db.prepare("SELECT id FROM comments WHERE body='first'").get().id;
  await comment(f, 1, 'an answer', top);
  await comment(f, 2, 'second');
  await f.request('/api/messages/send', post(2, { to: 'user-1', body: 'private words' }));
  await f.request('/api/messages/block', post(1, { user: 'user-2', blocked: true }));

  const note = await f.request('/api/admin/member-note', post(9, { user: 2, body: 'Warned once.' }));
  assert.equal(note.status, 200);
  assert.equal((await f.request('/api/admin/member-note', post(9, { user: 2, body: ' ' }))).status, 400);

  let d = await get(f, '/api/admin/member?u=user-2');
  assert.equal(d.user.username, 'user-2');
  assert.deepEqual([d.counts.comments, d.counts.commentsRemoved, d.counts.dms, d.counts.dmPeople, d.counts.blockedBy], [2, 0, 1, 1, 1]);
  assert.deepEqual(d.notes.map(n => [n.author, n.body]), [['user-9', 'Warned once.']]);
  assert.equal(d.comments[0].body, 'second');
  assert.ok(d.log.length);
  assert.ok(!JSON.stringify(d).includes('private words'));
  assert.ok(!('password_hash' in d.user));
  const owner = (await get(f, '/api/admin/member?u=user-1')).counts;
  assert.deepEqual([owner.published, owner.drafts, owner.deleted], [1, 1, 0]);

  // Counts first, and nothing moves.
  let r = await (await f.request('/api/admin/user', post(9, { id: 2, action: 'remove-comments' }))).json();
  assert.deepEqual([r.dryRun, r.total], [true, 2]);
  assert.equal(f.db.prepare("SELECT COUNT(*) n FROM comments WHERE status='visible'").get().n, 3);
  r = await (await f.request('/api/admin/user', post(9, { id: 2, action: 'remove-comments', dryRun: false }))).json();
  assert.equal(r.total, 2);
  const status = () => f.db.prepare('SELECT body, status FROM comments ORDER BY id').all().map(c => c.status);
  assert.deepEqual(status(), ['removed', 'hidden', 'removed']);
  // Restoring one brings its answers back, as for a comment removed by hand.
  await f.request('/api/admin/comment', post(9, { id: top, action: 'restore' }));
  assert.deepEqual(status(), ['visible', 'visible', 'removed']);

  d = await get(f, '/api/admin/member?u=user-2');
  await f.request('/api/admin/member-note', post(9, { action: 'delete', id: d.notes[0].id }));
  assert.deepEqual((await get(f, '/api/admin/member?u=user-2')).notes, []);

  // Admins only.
  for (const path of ['/api/admin/stats', '/api/admin/member?u=user-2']) {
    assert.equal((await f.request(path, as(2))).status, 403);
    assert.equal((await f.request(path)).status, 403);
  }
  assert.equal((await f.request('/api/admin/member-note', post(2, { user: 1, body: 'x' }))).status, 403);
  assert.equal((await f.request('/api/admin/member?u=nobody', as(9))).status, 404);
});

test('users list: filters, and how many there are in all', async t => {
  const f = await wiki(t);
  await get(f, '/api/admin/users'); // adds the banned column
  f.db.prepare('UPDATE users SET banned=1 WHERE id=2').run();
  const names = async q => { const d = await get(f, '/api/admin/users' + q); return [d.total, d.users.map(u => u.username)]; };
  assert.deepEqual(await names('?show=banned'), [1, ['user-2']]);
  assert.deepEqual(await names('?show=admins&q=user'), [1, ['user-9']]);
  assert.equal((await names('?show=pages'))[1][0], 'user-1');
  assert.equal((await names(''))[0], 3);
});
