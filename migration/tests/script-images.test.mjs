import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fixture } from './worker-fixture.mjs';

/* A script's stored images (/api/script-image), its tags, and the filter
   card on /scripts. */

const require = createRequire(import.meta.url);
const ScriptTags = require('../../assets/script-tags.js');
const Filters = require('../../assets/script-filters.js');
const PageRender = require('../../assets/render-page.js');

const post = (f, id, path, body) => f.request(path, {
  method: 'POST',
  headers: { ...(id ? { Cookie: 'botc_session=user-' + id } : {}), 'Content-Type': 'application/json' },
  body: JSON.stringify(body)
});
// A PNG header is all the Worker reads: the type and the two sides.
function png(w, h) {
  const b = Buffer.alloc(64);
  Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').copy(b);
  b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20); b[24] = 8; b[25] = 6;
  return 'data:image/png;base64,' + b.toString('base64');
}
const image = (kind, label) => ({ data: png(1500, 2000), thumb: png(480, 640), kind, label });

async function setup(t) {
  const f = await fixture();
  t.after(() => f.finish());
  const files = new Map();
  f.env.ART = {
    async put(k, v, o) { files.set(k, { v, o }); return { etag: 'e' }; },
    async get(k) {
      const o = files.get(k);
      return o ? { body: new Response(o.v).body, size: o.v.length, etag: 'e', httpEtag: '"e"', httpMetadata: o.o.httpMetadata, customMetadata: o.o.customMetadata, writeHttpMetadata(h) { h.set('Content-Type', o.o.httpMetadata.contentType); } } : null;
    },
    async head(k) { return files.has(k) ? { etag: 'e' } : null; },
    async delete(k) { for (const x of [].concat(k)) files.delete(x); },
    async list() { return { objects: [], truncated: false }; }
  };
  for (const id of [1, 2, 3]) {
    f.db.prepare("INSERT INTO users(id,username,password_hash,is_admin) VALUES(?,?,'',?)").run(id, 'user-' + id, id === 3 ? 1 : 0);
    f.state.sessions.set('sess:user-' + id, { userId: id, username: 'user-' + id, isAdmin: id === 3 });
  }
  f.insert('scripts', 'dusk', { slug: 'dusk', name: 'Dusk', author: 'x', characters: ['off-imp'] });
  f.db.prepare("UPDATE scripts SET owner_id=1, updated_at='2026-01-01 00:00:00' WHERE slug='dusk'").run();
  const data = () => JSON.parse(f.db.prepare("SELECT data FROM scripts WHERE slug='dusk'").get().data);
  const act = async (id, body, status = 200) => {
    const r = await post(f, id, '/api/script-image', { slug: 'dusk', ...body });
    assert.equal(r.status, status, await r.clone().text());
    return r.json();
  };
  return { f, files, data, act };
}

test('script images: who may change them, what is stored, and what is not', async t => {
  const { f, files, data, act } = await setup(t);
  await act(0, { action: 'set', images: [image('front', 'Sheet')] }, 401);
  await act(2, { action: 'set', images: [image('front', 'Sheet')] }, 403);
  await act(1, { action: 'set', images: [] }, 400);
  await act(1, { action: 'nope' }, 400);
  await act(1, { action: 'set', images: [{ data: 'data:image/svg+xml;base64,PHN2Zz4=', thumb: png(4, 4) }] }, 400);
  await act(1, { action: 'set', images: [{ data: 'data:image/png;base64,PHN2Zz4=', thumb: png(4, 4) }] }, 400);
  await act(1, { action: 'set', images: [{ data: png(9000, 10), thumb: png(4, 4) }] }, 400);
  assert.equal(files.size, 0, 'nothing refused was stored');

  const j = await act(1, { action: 'set', sig: PageRender.sheetSig(data()), images: [image('front', 'Sheet'), image('evil"', 'Night')] });
  assert.deepEqual(j.sheets.map(s => [s.kind, s.label, s.w, s.h]), [['front', 'Sheet', 1500, 2000], ['front', 'Night', 1500, 2000]]);
  assert.equal(files.size, 4);
  for (const s of j.sheets) assert.match(s.src, /^sheets\/dusk\/[a-z0-9]+\.png$/);
  assert.equal(PageRender.sheetsStale(data()), false);
  assert.equal(f.db.prepare("SELECT updated_at u FROM scripts WHERE slug='dusk'").get().u, '2026-01-01 00:00:00', 'an open editor is not made stale');

  const page = await (await f.request('/s/dusk')).text();
  assert.match(page, new RegExp('id="sv-sheet" href="\\.\\./assets/' + j.sheets[0].src));
  assert.match(page, new RegExp('og:image" content="[^"]*' + j.sheets[0].src.replace(/\//g, '\\/')));
  const file = await f.request('/assets/' + j.sheets[0].src);
  assert.equal(file.status, 200);
  assert.match(file.headers.get('cache-control'), /immutable/);
  const feed = await (await f.request('/scripts.json?fields=browse')).json();
  assert.deepEqual(feed[0].sheets, [{ src: j.sheets[0].src, thumb: j.sheets[0].thumb, w: 1500, h: 2000 }]);
});

test('script images: an upload is the default, a redraw keeps it, removing is remembered', async t => {
  const { files, data, act } = await setup(t);
  await act(1, { action: 'set', images: [image('front', 'Sheet')] });
  let j = await act(1, { action: 'add', image: image('front', 'Mine') });
  assert.deepEqual(j.sheets.map(s => s.kind), ['upload', 'front']);
  j = await act(1, { action: 'set', images: [image('front', 'New'), image('night', 'Night')] });
  assert.deepEqual(j.sheets.map(s => s.label), ['Mine', 'New', 'Night']);
  assert.equal(files.size, 6, 'the replaced drawing is deleted');
  j = await act(1, { action: 'default', src: j.sheets[1].src });
  assert.deepEqual(j.sheets.map(s => s.label), ['New', 'Mine', 'Night']);
  await act(1, { action: 'remove', src: 'sheets/dusk/none.png' }, 404);
  for (const s of j.sheets) j = await act(1, { action: 'remove', src: s.src });
  assert.deepEqual([j.sheets.length, j.sheetsOff, files.size], [0, true, 0]);
  assert.equal(PageRender.sheetsStale(data()), false);
  // Nothing draws them again unasked; asking does.
  assert.equal((await act(1, { action: 'set', auto: true, images: [image('front', 'Auto')] })).skipped, true);
  assert.equal((await act(1, { action: 'set', images: [image('front', 'Asked')] })).sheetsOff, false);
});

test('script images: a save, a forged one included, leaves them as they are', async t => {
  const { f, data, act } = await setup(t);
  const j = await act(1, { action: 'set', sig: 'abc', images: [image('front', 'Sheet')] });
  const r = await post(f, 1, '/api/script', { slug: 'dusk', name: 'Dusk', author: 'x', characters: ['off-imp', 'off-poisoner'],
    status: 'published', sheets: [{ src: 'sheets/other/x.png', thumb: 'https://evil.example/x.png' }], sheetSig: 'zzz' });
  assert.equal(r.status, 200, await r.clone().text());
  assert.deepEqual(data().sheets, j.sheets);
  assert.equal(data().sheetSig, 'abc');
  assert.equal(PageRender.sheetsStale(data()), true, 'a new roster asks for a new drawing');
  // A stored path outside sheets/ draws nothing.
  assert.deepEqual(PageRender.scriptSheets({ sheets: [{ src: 'https://evil.example/x.png', thumb: 'x' }, { src: 'sheets/../art/x.png', thumb: 'sheets/a/b.png' }] }), []);
});

test('script tags: only the list is kept, an old form does not clear them, and the sweep skips a choice', async t => {
  const { f, data } = await setup(t);
  const save = more => post(f, 1, '/api/script', { slug: 'dusk', name: 'Dusk', author: 'x', characters: ['off-imp'], status: 'published', ...more });
  await save({ tags: ['madness', 'Puzzle', '<b>', 'Madness', 4] });
  assert.deepEqual(data().tags, ['Puzzle', 'Madness']);
  assert.match(await (await f.request('/s/dusk')).text(), /href="\.\.\/scripts\?tag=Puzzle"/);
  await save({});
  assert.deepEqual(data().tags, ['Puzzle', 'Madness']);
  await save({ tags: [] });
  assert.deepEqual(data().tags, []);

  for (let i = 0; i < 6; i++) { f.insert('characters', 'mad-' + i, { name: 'Mad ' + i, team: 'minion', tags: 'Madness' }); f.db.prepare("UPDATE characters SET tags='Madness' WHERE slug=?").run('mad-' + i); }
  const roster = [0, 1, 2, 3, 4, 5].map(i => 'mad-' + i);
  f.insert('scripts', 'mad', { slug: 'mad', name: 'Mad', characters: roster });
  f.db.prepare("UPDATE scripts SET data=json_set(data,'$.characters',json(?)) WHERE slug='dusk'").run(JSON.stringify(roster));
  assert.equal((await post(f, 1, '/api/admin/script-tags', {})).status, 403);
  let r = await (await post(f, 3, '/api/admin/script-tags', {})).json();
  assert.deepEqual([r.dryRun, r.count, r.pages[0].slug, r.pages[0].tags], [true, 1, 'mad', ['Madness']]);
  r = await (await post(f, 3, '/api/admin/script-tags', { dryRun: false })).json();
  assert.equal(r.count, 1);
  assert.deepEqual(JSON.parse(f.db.prepare("SELECT data FROM scripts WHERE slug='mad'").get().data).tags, ['Madness']);
  assert.deepEqual(data().tags, []);
  const all = [].concat(...ScriptTags.GROUPS.map(g => g[1].map(x => x[0])));
  assert.equal(new Set(all.map(x => x.toLowerCase())).size, all.length);
});

test('the script filter card: each filter, how tags combine, and the sorts', () => {
  const list = Filters.rows([
    { slug: 'a', name: 'Ämber', author: 'Bim, Cole', characters: ['x'], tags: ['Puzzle', 'Madness'], v: 'b' },
    { slug: 'b', name: 'Bone', author: 'Cole', characters: Array(25).fill('off-imp'), tags: ['Puzzle'], curata: true, v: 'c' },
    { slug: 'c', name: 'Cat', author: 'Dee', characters: Array(40).fill('x').concat('off-imp'), v: 'a' },
    { slug: 'd', name: 'Dog', characters: [] }
  ]);
  const got = (more, ctx) => Filters.apply(list, { ...Filters.blank(), ...more }, ctx).map(r => r.slug).join('');
  assert.equal(got({}), 'dcba', 'newest first');
  assert.equal(got({ q: 'amber' }), 'a');
  assert.equal(got({ q: 'cole puz' }), 'ba');
  assert.equal(got({ tags: { Puzzle: 1, Madness: 1 } }), 'a');
  assert.equal(got({ tags: { Puzzle: 1, Madness: 1 }, tagMode: 'any' }), 'ba');
  assert.equal(got({ tags: { Puzzle: 1, Madness: 1 }, tagMode: 'one' }), 'b');
  assert.equal(got({ tags: { Madness: -1 } }), 'dcb');
  assert.equal(got({ sizes: { teensy: 1, large: 1 } }), 'dca');
  assert.equal(got({ mixes: { official: 1 } }), 'b');
  assert.equal(got({ mixes: { official: -1 } }), 'dca');
  assert.equal(got({ chars: { x: 1, 'off-imp': 1 } }), 'c');
  assert.equal(got({ authors: { Bim: 1, Dee: 1 }, tagMode: 'any' }), 'ca');
  assert.equal(got({ authors: { Bim: 1, Cole: 1 } }), 'a');
  assert.equal(got({ authors: { Bim: 1, Cole: 1 }, tagMode: 'one' }), 'b');
  assert.equal(got({ curata: 1 }), 'b');
  assert.equal(got({ curata: -1 }), 'dca');
  const on = { listOf: slug => ({ b: 0, c: 0, d: 7 })[slug] ?? -1 };
  assert.equal(got({ fav: { 0: 1 } }, on), 'cb');
  assert.equal(got({ fav: { 0: -1 } }, on), 'da');
  assert.equal(got({ tags: { Madness: 1 }, authors: { Dee: 1 }, tagMode: 'any' }), 'ca', 'across groups');
  assert.equal(got({ fav: { 0: 1 }, curata: 1 }, on), 'b');
  assert.equal(got({ fav: { 0: 1 }, curata: 1, tagMode: 'one' }, on), 'c');
  assert.equal(got({ sort: 'name', dir: 'asc' }), 'abcd');
  assert.equal(got({ sort: 'size', dir: 'desc' }), 'cbad');
  assert.equal(got({ sort: 'updated', dir: 'desc' }), 'bacd');
  assert.equal(Filters.activeCount({ ...Filters.blank(), q: 'x', tags: { Puzzle: 1 }, curata: -1 }), 3);
});
