// The new-accounts list counts each account's comments and messages. Both
// counts have to come off an index, or every account shown costs a read of the
// whole table; and a database whose comments table is older than the index has
// to get it without anybody running a migration.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './worker-fixture.mjs';

const COMMENTS = `CREATE TABLE comments (id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT NOT NULL DEFAULT (datetime('now')),
    entity_type TEXT NOT NULL, slug TEXT NOT NULL, user_id INTEGER NOT NULL, body TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'visible', removed_by TEXT, removed_at TEXT, parent_id INTEGER,
    pinned INTEGER NOT NULL DEFAULT 0, images TEXT);
  CREATE INDEX idx_comments_page ON comments(entity_type, slug, id);
  CREATE INDEX idx_comments_status_id ON comments(status, id DESC);
  CREATE TABLE comment_reports (id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT NOT NULL DEFAULT (datetime('now')),
    comment_id INTEGER NOT NULL, reporter_id INTEGER NOT NULL, reason TEXT, status TEXT NOT NULL DEFAULT 'open');
  CREATE INDEX idx_comment_reports_st ON comment_reports(status, comment_id);
  ALTER TABLE users ADD COLUMN comment_terms TEXT;`;

// The live database as it was before the index: tables and rows in place.
async function live(indexed) {
  const f = await fixture();
  f.db.exec(COMMENTS + (indexed ? 'CREATE INDEX idx_comments_user ON comments(user_id);' : ''));
  f.db.exec(`INSERT INTO users(id, username, email, password_hash, is_admin) VALUES (1,'boss','b@x','x',1), (2,'ann','a@x','x',0), (3,'ben','c@x','x',0), (4,'cat','d@x','x',0)`);
  f.state.sessions.set('sess:t', { userId: 1, username: 'boss', isAdmin: true });
  f.insert('characters', 'a', { name: 'A', team: 'demon', ability: 'x' });
  const say = f.db.prepare("INSERT INTO comments(entity_type,slug,user_id,body) VALUES('character','a',?,'Hi')");
  for (let i = 0; i < 30; i++) say.run(i % 3 ? 2 : 3);
  await f.request('/api/messages', { headers: { Cookie: 'botc_session=t' } });   // creates dms
  f.db.exec("INSERT INTO dms(sender_id,recipient_id,body) VALUES (2,3,'x'),(2,3,'y'),(3,2,'z')");
  f.newUsers = async () => {
    const res = await f.request('/api/admin/new-users?days=90', { headers: { Cookie: 'botc_session=t' } });
    assert.equal(res.status, 200);
    return (await res.json()).users.sort((x, y) => x.id - y.id);
  };
  f.plan = () => f.db.prepare('EXPLAIN QUERY PLAN ' + f.calls.findLast(c => /AS dms_sent/.test(c.sql)).sql)
    .all('-90 day').map(r => r.detail);
  f.index = () => !!f.db.prepare("SELECT 1 FROM sqlite_master WHERE name='idx_comments_user'").get();
  return f;
}
const thread = f => f.request('/api/comments?type=character&slug=a');

test('opening any comment section gives an older database the index the new-accounts list needs', async () => {
  const f = await live();
  // Before: the list still answers, by reading the whole table per account.
  const before = await f.newUsers();
  assert.deepEqual(before.map(u => [u.id, u.comments, u.dms_sent]), [[1, 0, 0], [2, 20, 2], [3, 10, 1], [4, 0, 0]]);
  assert.ok(f.plan().includes('SCAN m'));
  assert.equal(f.index(), false);

  // A logged-out reader opening a page's comments is enough.
  assert.equal((await thread(f)).status, 200);
  assert.equal(f.index(), true);
  assert.deepEqual(await f.newUsers(), before);
  const plan = f.plan();
  assert.ok(plan.includes('SEARCH m USING COVERING INDEX idx_comments_user (user_id=?)'), plan.join('\n'));
  assert.ok(plan.includes('SEARCH d USING COVERING INDEX idx_dms_sender (sender_id=?)'), plan.join('\n'));
  await f.finish();
});

test('an index that cannot be built does not take the comments down', async () => {
  const f = await live();
  const prepare = f.env.DB.prepare;
  f.env.DB.prepare = sql => {
    if (/idx_comments_user/.test(sql)) throw new Error('D1_ERROR: timed out');
    return prepare(sql);
  };
  const log = console.error; console.error = () => {};
  try {
    const res = await thread(f);
    assert.equal(res.status, 200);
    assert.equal((await res.json()).comments.length, 30);
    assert.equal((await f.newUsers())[1].comments, 20);
  } finally { console.error = log; }
  await f.finish();
});

test('once the index is there, nothing is created again', async () => {
  const f = await live(true);
  assert.equal((await thread(f)).status, 200);
  assert.deepEqual(f.calls.filter(c => /comment/.test(c.sql) && /^\s*(CREATE|ALTER)/.test(c.sql)), []);
  await f.finish();
});
