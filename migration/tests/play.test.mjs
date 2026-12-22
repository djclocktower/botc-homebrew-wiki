/* Online play, the wiki's half: the switch, who may set it, and what the rooms
   Worker (rooms/) is told about a reader. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fixture } from './worker-fixture.mjs';

const as = who => ({ headers: { Cookie: 'botc_session=' + who } });
async function setup(t) {
  const f = await fixture(); t.after(() => f.finish());
  f.db.prepare("INSERT INTO users(id,username,password_hash,is_admin) VALUES(1,'admin','',1)").run();
  f.db.prepare("INSERT INTO users(id,username,password_hash,display_name,email) VALUES(2,'member','','Mem Ber','m@example.com')").run();
  f.state.sessions.set('sess:admin', { userId: 1, username: 'admin', isAdmin: true });
  f.state.sessions.set('sess:member', { userId: 2, username: 'member', isAdmin: false });
  const get = async (path, who) => { const r = await f.request(path, who ? as(who) : {}); return { status: r.status, body: await r.json(), res: r }; };
  const set = async (who, mode) => { const r = await f.request('/api/admin/play', { method: 'POST', headers: { ...as(who).headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ mode }) }); return r.status; };
  return { f, get, set };
}

test('online play is off until an admin turns it on', async t => {
  const { get, set } = await setup(t);
  assert.deepEqual((await get('/api/play-access')).body, { mode: 'off', user: null });
  assert.equal(await set('member', 'on'), 403);
  assert.equal(await set('admin', 'maybe'), 400);
  assert.equal((await get('/api/play-access')).body.mode, 'off');
  assert.equal(await set('admin', 'test'), 200);
  assert.equal((await get('/api/play-access')).body.mode, 'test');
  assert.equal((await get('/api/admin/play', 'member')).status, 403);
  assert.deepEqual((await get('/api/admin/play', 'admin')).body, { mode: 'test' });
});

test('the rooms Worker is told who is asking, and no more than it needs', async t => {
  const { f, get } = await setup(t);
  const { body, res } = await get('/api/play-access', 'member');
  assert.deepEqual(body, { mode: 'off', banned: false, user: { id: 2, name: 'Mem Ber', admin: false } });
  assert.equal(res.headers.get('Cache-Control'), 'no-store');
  assert.equal((await get('/api/play-access', 'admin')).body.user.admin, true);
  f.db.prepare('ALTER TABLE users ADD COLUMN banned INTEGER DEFAULT 0').run();
  f.db.prepare('UPDATE users SET banned=1 WHERE id=2').run();
  assert.equal((await get('/api/play-access', 'member')).body.banned, true);
});

test('without the rooms Worker the wiki says so', async t => {
  const { get } = await setup(t);
  const st = await get('/api/play/status');
  assert.equal(st.status, 200); assert.equal(st.body.ready, false);
  assert.equal((await get('/api/play/rooms')).status, 503);
});

test('only the Grimoire may ask for the microphone', async () => {
  const text = await readFile(new URL('../../_headers', import.meta.url), 'utf8');
  const block = text.match(/^\/grimoire\n((?:[ \t]+.*\n)+)/m)[1];
  assert.match(block, /! Permissions-Policy\n\s+Permissions-Policy: camera=\(\), microphone=\(self\)/);
  assert.equal((text.match(/microphone=\(self\)/g) || []).length, 1);
});
