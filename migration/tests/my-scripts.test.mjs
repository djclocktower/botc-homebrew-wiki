import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './worker-fixture.mjs';

/* My Scripts on the account (/api/my-scripts): saving, the 50 limit, a
   save from a stale browser keeping both versions, deleting, privacy, and
   the logo/background upload's minted key. */

const as = id => (id ? { Cookie: 'botc_session=user-' + id } : {});
const post = (f, id, path, body) => f.request(path, {
  method: 'POST', headers: { ...as(id), 'Content-Type': 'application/json', 'X-Tool-Owner': String(id) }, body: JSON.stringify(body)
});
const list = async (f, id) => (await (await f.request('/api/my-scripts', { headers: as(id) })).json()).scripts;

async function setup() {
  const f = await fixture();
  for (const id of [1, 2]) {
    f.db.prepare("INSERT INTO users(id,username,password_hash) VALUES(?,?,'')").run(id, 'user-' + id);
    f.state.sessions.set('sess:user-' + id, { userId: id, username: 'user-' + id });
  }
  return f;
}

test('scripts save to the account, stay private, and are deleted on request', async t => {
  const f = await setup();
  t.after(() => f.finish());
  assert.equal((await f.request('/api/my-scripts')).status, 401);
  assert.equal((await post(f, 0, '/api/my-scripts', { put: [] })).status, 401);

  let r = await post(f, 1, '/api/my-scripts', {
    put: [{ id: 'abc', chars: ['off-imp', 'x'], meta: { name: 'Night', libId: 'abc' }, updated: 1000, base: 0 }]
  });
  const j = await r.json();
  assert.equal(r.status, 200);
  assert.ok(j.saved.abc > 0);
  const mine = await list(f, 1);
  assert.equal(mine.length, 1);
  assert.deepEqual(mine[0].chars, ['off-imp', 'x']);
  assert.equal(mine[0].meta.name, 'Night');
  assert.deepEqual(await list(f, 2), [], 'one account never sees another\'s scripts');
  // the list names its account by id, so a browser can tell whose list it holds after a rename
  assert.equal((await (await f.request('/api/my-scripts', { headers: as(1) })).json()).owner, 1);
  assert.equal((await (await f.request('/api/my-scripts', { headers: as(2) })).json()).owner, 2);

  // an ordinary save on the stamp it was given
  r = await post(f, 1, '/api/my-scripts', { put: [{ id: 'abc', chars: ['off-imp'], meta: { name: 'Night 2' }, updated: 2000, base: j.saved.abc }] });
  assert.equal((await r.json()).conflicts, 0);
  assert.equal((await list(f, 1))[0].meta.name, 'Night 2');

  r = await post(f, 1, '/api/my-scripts', { remove: ['abc'] });
  assert.equal(r.status, 200);
  assert.deepEqual(await list(f, 1), []);
});

test('a save from a browser that missed another device\'s save keeps both', async t => {
  const f = await setup();
  t.after(() => f.finish());
  const first = (await (await post(f, 1, '/api/my-scripts', {
    put: [{ id: 's1', chars: ['a'], meta: { name: 'Mire' }, updated: 1000, base: 0 }]
  })).json()).saved.s1;
  // device B saves on the current stamp
  await post(f, 1, '/api/my-scripts', { put: [{ id: 's1', chars: ['a', 'b'], meta: { name: 'Mire' }, updated: 3000, base: first }] });
  // device A, still on the first stamp, saves an OLDER edit: B's stays, A's is a copy
  let j = await (await post(f, 1, '/api/my-scripts', {
    put: [{ id: 's1', chars: ['a', 'c'], meta: { name: 'Mire' }, updated: 2000, base: first }]
  })).json();
  assert.equal(j.conflicts, 1);
  let rows = await list(f, 1);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.find(x => x.id === 's1').chars, ['a', 'b']);
  assert.equal(rows.find(x => x.id !== 's1').meta.name, 'Mire (older copy)');

  // a NEWER edit from a stale browser wins the id; the server's goes to a copy
  j = await (await post(f, 1, '/api/my-scripts', {
    put: [{ id: 's1', chars: ['z'], meta: { name: 'Mire' }, updated: 9000, base: first }]
  })).json();
  assert.equal(j.conflicts, 1);
  rows = await list(f, 1);
  assert.equal(rows.length, 3);
  assert.deepEqual(rows.find(x => x.id === 's1').chars, ['z']);
});

test('fifty scripts is the limit, and bad entries are refused', async t => {
  const f = await setup();
  t.after(() => f.finish());
  const put = [];
  for (let i = 0; i < 52; i++) put.push({ id: 'n' + i, chars: [], meta: { name: 'S' + i }, updated: i, base: 0 });
  put.push({ id: 'bad id!', chars: [], meta: {} });
  const j = await (await post(f, 1, '/api/my-scripts', { put })).json();
  assert.equal(j.full, 2);
  assert.equal((await list(f, 1)).length, 50);
});

test('a logo upload is stored under a key the server mints', async t => {
  const f = await setup();
  t.after(() => f.finish());
  const store = new Map();
  f.env.ART = { async put(k, body, o) { store.set(k, { body, o }); }, async get() { return null; }, async delete() {}, async list() { return { objects: [] }; } };
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da6364f8ff1f0003030200ef9c5d4b0000000049454e44ae426082', 'hex');
  assert.equal((await post(f, 0, '/api/my-scripts/image', { data: 'data:image/png;base64,' + png.toString('base64') })).status, 401);
  let r = await post(f, 1, '/api/my-scripts/image', { data: 'data:image/png;base64,' + png.toString('base64') });
  const j = await r.json();
  assert.equal(r.status, 200);
  assert.match(j.path, /^library\/1\/[a-z0-9]+\.png$/);
  assert.ok(store.has(j.path));
  f.env.ART.list = async () => ({ objects: Array(200).fill({}) });
  assert.equal((await post(f, 1, '/api/my-scripts/image', { data: 'data:image/png;base64,' + png.toString('base64') })).status, 409);
  f.env.ART.list = async () => ({ objects: [] });
  r = await post(f, 1, '/api/my-scripts/image', { data: 'data:image/png;base64,' + Buffer.from('<html>').toString('base64') });
  assert.equal(r.status, 400, 'bytes that are not the declared image are refused');
});

test('conflict copies are bounded, and the losing browser is told', async t => {
  const f = await setup();
  t.after(() => f.finish());
  const first = (await (await post(f, 1, '/api/my-scripts', {
    put: [{ id: 's1', chars: ['a'], meta: { name: 'Mire' }, updated: 5000, base: 0 }]
  })).json()).saved.s1;
  // an older edit on a stale stamp loses: the account's stays, and the reply says so
  let j = await (await post(f, 1, '/api/my-scripts', {
    put: [{ id: 's1', chars: ['old'], meta: { name: 'Mire' }, updated: 1000, base: first - 1 }]
  })).json();
  assert.deepEqual(j.lost, ['s1']);
  assert.equal(j.saved.s1, undefined, 'a losing save is not reported as saved');
  // stale saves cannot grow the account without end
  const put = [];
  for (let i = 0; i < 60; i++) put.push({ id: 's1', chars: ['x' + i], meta: { name: 'Mire' }, updated: 100 + i, base: 1 });
  await post(f, 1, '/api/my-scripts', { put });
  j = await (await post(f, 1, '/api/my-scripts', { put })).json();
  assert.ok((await list(f, 1)).length <= 70, 'copies stop at the ceiling');
  assert.ok(j.full > 0);
  assert.deepEqual((await list(f, 1)).find(x => x.id === 's1').chars, ['a'], 'the account\'s newer version is untouched');
});

test('two saves on the same stamp at once: one wins, the other is kept as a copy', async t => {
  const f = await setup();
  t.after(() => f.finish());
  const first = (await (await post(f, 1, '/api/my-scripts', {
    put: [{ id: 's1', chars: ['a'], meta: { name: 'Mire' }, updated: 1000, base: 0 }]
  })).json()).saved.s1;
  const save = (c, at) => post(f, 1, '/api/my-scripts', { put: [{ id: 's1', chars: [c], meta: { name: 'Mire' }, updated: at, base: first }] }).then(r => r.json());
  await Promise.all([save('b', 2000), save('c', 3000), save('d', 4000)]);
  const rows = await list(f, 1);
  const kept = rows.map(x => x.chars[0]).sort().join('');
  assert.equal(rows.length, 3, 'nothing is dropped');
  assert.equal(kept, 'bcd');
  assert.deepEqual(rows.find(x => x.id === 's1').chars, ['d'], 'the newest edit keeps the script');
});

test('an old tab cannot write or delete under a new session', async t => {
  const f = await setup();
  t.after(() => f.finish());
  for (const path of ['/api/my-scripts', '/api/my-scripts/image', '/api/my-designs', '/api/fancy-design']) {
    const r = await f.request(path, { method: 'POST',
      headers: { ...as(2), 'Content-Type': 'application/json', 'X-Tool-Owner': '1' },
      body: JSON.stringify({ remove: 's1' }) });
    assert.equal(r.status, 409);
    assert.equal((await r.json()).accountChanged, true);
  }
});

const put = (f, e) => post(f, 1, '/api/my-scripts', { put: [e] }).then(r => r.json());
const entry = (chars, updated, base, meta) => ({ id: 's1', chars, meta: meta || { name: 'Mire' }, updated, base });

test('the older copy is written before the script it is a copy of', async t => {
  const f = await setup();
  t.after(() => f.finish());
  await put(f, entry(['a'], 1000, 0));
  // the save fails on the write that replaces the script (which may still have landed)
  f.state.intercept = ({ sql, value }) => {
    if (/^UPDATE script_library/.test(sql)) throw new Error('D1 down');
    return value;
  };
  const r = await f.safeRequest('/api/my-scripts', { method: 'POST',
    headers: { ...as(1), 'Content-Type': 'application/json', 'X-Tool-Owner': '1' }, body: JSON.stringify({ put: [entry(['b'], 2000, 1)] }) });
  assert.equal(r.status, 500);
  f.state.intercept = null;
  const rows = await list(f, 1);
  assert.deepEqual(rows.find(x => x.meta.name === 'Mire (older copy)').chars, ['a'], 'the version that was there is never lost');

  // no room for the copy: nothing is replaced
  const add = f.db.prepare("INSERT INTO script_library(user_id,id,data,updated,saved) VALUES(1,?,'{}',1,1)");
  for (let i = 0; i < 68; i++) add.run('n' + i);
  const j = await put(f, entry(['z'], 9000, 1));
  assert.equal(j.full, 1);
  assert.deepEqual((await list(f, 1)).find(x => x.id === 's1').chars, ['b']);
});

test('a delete from a stale browser keeps a script saved again since', async t => {
  const f = await setup();
  t.after(() => f.finish());
  const first = (await put(f, entry(['a'], 1000, 0))).saved.s1;
  const second = (await put(f, entry(['b'], 2000, first))).saved.s1;
  assert.notEqual(first, second);
  for (const body of [{ remove: [{ id: 's1', base: first }] }, { remove: ['s1'], base: first }, { remove: 's1', base: first }]) {
    const r = await post(f, 1, '/api/my-scripts', body);
    assert.equal(r.status, 200);
    const j = await r.json();
    assert.equal(j.kept, true);
    assert.deepEqual(j.script, { id: 's1', chars: ['b'], meta: { name: 'Mire' }, updated: 2000, saved: second });
    assert.deepEqual(j.keptScripts, [j.script]);
  }
  let j = await (await post(f, 1, '/api/my-scripts', { remove: [{ id: 's1', base: second }, { id: 'gone', base: 5 }] })).json();
  assert.equal(j.kept, undefined);
  assert.deepEqual(await list(f, 1), []);
  // no base: as before
  await put(f, entry(['a'], 1000, 0));
  await post(f, 1, '/api/my-scripts', { remove: ['s1'] });
  assert.deepEqual(await list(f, 1), []);
});

function bucket(files) {
  return {
    files, fail: '',
    async list({ prefix, limit }) {
      if (this.fail && prefix.startsWith(this.fail)) throw new Error('R2 down');
      const all = [...files].filter(([k]) => k.startsWith(prefix)).map(([key, v]) => ({ key, uploaded: v.uploaded, customMetadata: {} }));
      return { objects: all.slice(0, limit), truncated: all.length > limit };
    },
    async get(k) { const v = files.get(k); return v ? { async text() { return v.body; }, async json() { return JSON.parse(v.body); } } : null; },
    async put(k, body) { files.set(k, { body, uploaded: new Date() }); },
    async delete(k) { for (const x of [].concat(k)) files.delete(x); }
  };
}
const old = () => ({ body: 'x', uploaded: new Date(Date.now() - 30 * 86400000) });

test('deleting a script frees the images nothing else uses', async t => {
  const f = await setup();
  t.after(() => f.finish());
  const files = new Map(['gone', 'script', 'design', 'page'].map(n => ['library/1/' + n + '.png', old()]));
  files.set('library/1/fresh.png', { body: 'x', uploaded: new Date() });
  files.set('library/2/other.png', old());
  files.set('fancy-mine/1/d.json', { body: '{"script":[{"id":"_meta","logo":"https://botchomebrew.wiki/assets/library/1/design.png"}]}', uploaded: new Date() });
  f.env.ART = bucket(files);
  f.insert('scripts', 'pub', { slug: 'pub', name: 'Pub', logo: 'library/1/page.png' });
  await put(f, { ...entry(['a'], 1, 0, { name: 'A', logo: 'library/1/gone.png' }), id: 'a' });
  await put(f, { ...entry(['a'], 1, 0, { name: 'B', logo: 'library/1/script.png' }), id: 'b' });
  const remove = async id => { await post(f, 1, '/api/my-scripts', { remove: [id] }); await Promise.all(f.background); };

  f.env.ART.fail = 'fancy-mine/';
  await remove('a');
  assert.equal(files.size, 7, 'a read that fails deletes nothing');
  f.env.ART.fail = '';
  await put(f, { ...entry(['a'], 1, 0), id: 'c' });
  await remove('c');
  assert.deepEqual([...files.keys()].filter(k => k.startsWith('library/')).sort(),
    ['library/1/design.png', 'library/1/fresh.png', 'library/1/page.png', 'library/1/script.png', 'library/2/other.png']);
});

test('at the image limit, unused images make room', async t => {
  const f = await setup();
  t.after(() => f.finish());
  const files = new Map();
  for (let i = 0; i < 200; i++) files.set('library/1/i' + i + '.png', old());
  f.env.ART = bucket(files);
  await put(f, entry(['a'], 1, 0, { name: 'A', logo: 'library/1/i7.png' }));
  const png = '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da6364f8ff1f0003030200ef9c5d4b0000000049454e44ae426082';
  const r = await post(f, 1, '/api/my-scripts/image', { data: 'data:image/png;base64,' + Buffer.from(png, 'hex').toString('base64') });
  assert.equal(r.status, 200);
  assert.deepEqual([...files.keys()].sort(), ['library/1/i7.png', (await r.json()).path].sort());
});

test('/api/me answers 503, and keeps the cookie, when the account cannot be read', async t => {
  const f = await setup();
  t.after(() => f.finish());
  f.state.intercept = ({ sql, value }) => { if (/SELECT username, email/.test(sql)) throw new Error('D1 down'); return value; };
  const r = await f.request('/api/me', { headers: as(1) });
  assert.equal(r.status, 503);
  assert.equal(r.headers.get('Set-Cookie'), null);
});

test('a deleted account\'s scripts come back with a full restore; a kept page keeps its logo', async t => {
  const f = await setup();
  t.after(() => f.finish());
  const files = new Map(['mine', 'page'].map(n => ['library/1/' + n + '.png', { body: 'x', uploaded: new Date() }]));
  f.env.ART = bucket(files);
  f.insert('scripts', 'pub', { slug: 'pub', name: 'Pub', logo: 'library/1/page.png' });
  f.db.prepare('UPDATE scripts SET owner_id=1').run();
  await put(f, entry(['a'], 1000, 0, { name: 'Mire', logo: 'library/1/mine.png' }));
  let r = await post(f, 1, '/api/account/delete', { confirm: 'user-1', keepPages: true });
  assert.equal(r.status, 200, await r.clone().text());
  const { backup } = await r.json();
  assert.deepEqual([...files.keys()].filter(k => k.startsWith('library/')), ['library/1/page.png']);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM script_library').get().n, 0);

  f.db.prepare('UPDATE users SET is_admin=1 WHERE id=2').run();
  const restore = body => post(f, 2, '/api/admin/restore-account', { key: backup, ...body }).then(x => x.json());
  assert.equal((await restore({ type: 'script', slug: 'pub', username: 'user-2' })).myScripts, 0, 'one page is one page');
  assert.equal((await restore({ username: 'user-2' })).myScripts, 1);
  const mine = await list(f, 2);
  assert.deepEqual([mine[0].id, mine[0].chars, mine[0].meta.name], ['s1', ['a'], 'Mire']);
  assert.equal((await restore({ username: 'user-2' })).myScripts, 0, 'a second run changes nothing');
});
