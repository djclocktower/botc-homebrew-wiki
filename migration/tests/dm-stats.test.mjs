import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './worker-fixture.mjs';

/* Dashboard -> Direct Messages: how many, never what or between whom. */

const as = id => ({ headers: { Cookie: 'botc_session=user-' + id } });
const post = (id, body) => ({
  method: 'POST',
  headers: { Cookie: 'botc_session=user-' + id, 'Content-Type': 'application/json' },
  body: JSON.stringify(body)
});
function users(f) {
  for (const id of [1, 2, 3, 9]) {
    f.db.prepare("INSERT INTO users(id,username,password_hash,is_admin) VALUES(?,?,'',?)").run(id, 'user-' + id, id === 9 ? 1 : 0);
    f.state.sessions.set('sess:user-' + id, { userId: id, username: 'user-' + id, isAdmin: id === 9 });
  }
}
const stats = async f => (await f.request('/api/admin/dm-stats', as(9))).json();

test('the DM numbers count messages people wrote, and give nothing else away', async t => {
  const f = await fixture();
  t.after(() => f.finish());
  users(f);
  const send = async (from, to, body) =>
    assert.equal((await f.request('/api/messages/send', post(from, { to: 'user-' + to, body }))).status, 200);

  const empty = await stats(f);
  assert.equal(empty.total, 0);
  assert.deepEqual([empty.topSenders, empty.mostBlocked], [[], []]);

  await send(1, 2, 'secret one');
  await send(2, 1, 'secret two');
  await send(1, 3, 'secret three');
  await f.request('/api/messages/block', post(3, { user: 'user-1', blocked: true }));
  await f.request('/api/messages/report', post(2, { with: 'user-1', reason: 'secret reason' }));
  f.db.prepare("INSERT INTO dms(ts,sender_id,recipient_id,body) VALUES(datetime('now','-60 day'),2,3,'secret old')").run();

  // A real notification: an admin takes somebody's page down.
  f.insert('characters', 'imp-two', { slug: 'imp-two', name: 'Imp Two', team: 'demon' });
  f.db.prepare("UPDATE characters SET owner_id=1 WHERE slug='imp-two'").run();
  assert.equal((await f.request('/api/admin/draft-page', post(9, { type: 'character', slug: 'imp-two', reason: 'needs an icon' }))).status, 200);

  // Hiding a conversation from yourself does not take it out of the count.
  await f.request('/api/messages/delete', post(1, { with: 'user-3' }));

  const d = await stats(f);
  assert.deepEqual(
    [d.total, d.day, d.week, d.month, d.conversations, d.activeConversations, d.activeSenders, d.unread, d.notices, d.blocks, d.reports],
    [4, 3, 3, 3, 3, 2, 2, 4, 1, 1, 1]);
  assert.deepEqual(d.topSenders, [
    { username: 'user-1', messages: 2, people: 2 },
    { username: 'user-2', messages: 1, people: 1 }
  ]);
  assert.deepEqual(d.mostBlocked, [{ username: 'user-1', n: 1 }]);
  assert.ok(!JSON.stringify(d).includes('secret'));

  // The new-account list counts the same way (its query needs the comments
  // table, which a first comment creates).
  f.insert('characters', 'pub', { slug: 'pub', name: 'Pub', team: 'townsfolk' });
  const c = await f.request('/api/comments', post(3, { type: 'character', slug: 'pub', body: 'a comment', agree: true }));
  assert.equal(c.status, 200, await c.clone().text());
  const nu = await (await f.request('/api/admin/new-users?days=7', as(9))).json();
  assert.equal(nu.users.find(u => u.username === 'user-9').dms_sent, 0);
  assert.equal(nu.users.find(u => u.username === 'user-1').dms_sent, 2);

  assert.equal((await f.request('/api/admin/dm-stats', as(1))).status, 403);
  assert.equal((await f.request('/api/admin/dm-stats')).status, 403);
  // Still nothing to read without a report.
  assert.equal((await f.request('/api/admin/dm-thread?a=user-1&b=user-3', as(9))).status, 403);
});

test('rows written by code without the column still count right, before and after', async t => {
  const f = await fixture();
  t.after(() => f.finish());
  users(f);
  f.db.exec(`CREATE TABLE IF NOT EXISTS dms (
    id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT NOT NULL DEFAULT (datetime('now')),
    sender_id INTEGER NOT NULL, recipient_id INTEGER NOT NULL, body TEXT NOT NULL, read_at TEXT,
    sender_deleted INTEGER NOT NULL DEFAULT 0, recipient_deleted INTEGER NOT NULL DEFAULT 0)`);
  // What the live Worker writes, old rows and while a preview runs beside it.
  const old = () => f.db.exec("INSERT INTO dms(sender_id,recipient_id,body,sender_deleted) VALUES(1,2,'commented on a page',1),(1,2,'hello',0)");
  const counts = async () => { const d = await stats(f); return [d.total, d.notices]; };
  old();
  assert.deepEqual(await counts(), [1, 1]);
  old();
  assert.deepEqual(await counts(), [2, 2]);
  // Hiding the conversation does not turn messages into notices.
  await f.request('/api/messages/delete', post(1, { with: 'user-2' }));
  assert.deepEqual(await counts(), [2, 2]);
});
