// The character feed as a change from the copy a browser already holds
// (worker/feed-patch.js, assets/feed-changes.js). Whatever happens, what the
// page is given has to be what the plain feed would have given it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { fixture } from './worker-fixture.mjs';
import { feedMarks, feedPatch, unpackMarks } from '../../worker/feed-patch.js';

const DATA_JS = await readFile(new URL('../../assets/data.js', import.meta.url), 'utf8');
const CHANGES_JS = await readFile(new URL('../../assets/feed-changes.js', import.meta.url), 'utf8');
const ORIGIN = 'https://botchomebrew.wiki';
const CHROME = { 'Sec-CH-UA': '"Google Chrome";v="150", "Chromium";v="150", "Not)A;Brand";v="24"' };
const same = (a, b, note) => assert.ok(JSON.stringify(a) === JSON.stringify(b), note || 'not the same feed');

function bucket() {
  const files = new Map();
  return {
    files,
    async put(key, value) { files.set(key, { bytes: new Uint8Array(value.buffer.slice(0)), uploaded: new Date() }); },
    async get(key) { const o = files.get(key); return o ? { arrayBuffer: async () => o.bytes.slice().buffer } : null; },
    async list({ prefix, cursor, limit }) {
      const keys = [...files.keys()].filter(k => k.startsWith(prefix) && k > (cursor || '')).sort(), page = keys.slice(0, Math.min(limit, 2));
      return { objects: page.map(key => ({ key, uploaded: files.get(key).uploaded })),
        truncated: page.length < keys.length, cursor: page[page.length - 1] };
    },
    async delete(keys) { for (const k of [].concat(keys)) files.delete(k); }
  };
}
async function server(t, count = 40) {
  const f = await fixture(); t.after(() => f.finish());
  f.env.ART = bucket();
  f.db.exec("INSERT OR REPLACE INTO settings(key,value) VALUES('feed_changes','1')");
  for (let i = 0; i < count; i++) f.insert('characters', 'char-' + i, { name: 'Name ' + i, team: 'townsfolk',
    ability: 'Each night, choose ' + i + ' players:\n"},{\\" [1,2] 太一 \ud83d\ude00 ,\\n', creator: 'Someone', tags: 'Information', jinxes: [{ id: 'imp', reason: 'x' }] });
  return f;
}
// One browser: its Cache Storage and localStorage outlive its pages.
function browser(f) {
  const store = new Map(), local = new Map(), asked = [], b = { store, local, asked, full: false, on: null, chrome: true };
  b.page = (extra, plain) => {
    const timers = [];
    const context = vm.createContext({
      window: { addEventListener() {}, crypto, TextDecoder }, crypto,
      navigator: b.chrome ? { userAgentData: { brands: [{ brand: 'Not)A;Brand', version: '24' }, { brand: 'Chromium', version: '150' }] } } : {}, URL, Response, TextEncoder, TextDecoder, Uint8Array, Promise, console,
      location: new URL(ORIGIN + '/search'), setTimeout: (fn, ms) => { if (!ms) timers.push(fn); else setTimeout(fn, ms / 100).unref(); },
      document: { baseURI: ORIGIN + '/search', cookie: '', querySelector: () => null },
      localStorage: { getItem: k => local.has(k) ? local.get(k) : null, setItem: (k, v) => local.set(k, String(v)), removeItem: k => local.delete(k) },
      caches: { async open() { return {
        async match(k) { if (b.hang) return new Promise(() => {}); const r = store.get(k); return r && new Response(r.body, { headers: r.headers }); },
        async put(k, r) {
          const body = await r.arrayBuffer();
          if (b.full) throw new Error('QuotaExceededError');
          store.set(k, { body, headers: Object.fromEntries(['ETag', 'X-Botc-Feed-Changes'].filter(h => r.headers.get(h)).map(h => [h, r.headers.get(h)])) });
        },
        async delete(k) { return store.delete(k); } }; } },
      fetch: async (url, options) => {
        const path = String(url).replace(ORIGIN, '');
        asked.push(path);
        const answer = b.on && await b.on(path, options);
        return answer || f.request(path, b.chrome ? { headers: CHROME } : {});
      }, ...extra });
    vm.runInContext(DATA_JS, context);
    if (!plain) vm.runInContext(CHANGES_JS, context);
    return { json: context.window.BotcData.json, open: context.window.FeedChanges && context.window.FeedChanges.open,
      async settle() { for (let i = 0; i < 5; i++) { timers.splice(0).forEach(fn => fn()); await new Promise(r => setTimeout(r, 2)); } await f.settle(); } };
  };
  b.visit = async (path = 'characters.json?fields=card', extra, plain) => {
    asked.length = 0;
    const page = b.page(extra, plain), rows = await page.json(path);
    await page.settle();
    return rows;
  };
  return b;
}
const truth = async (f, path = '/characters.json?fields=card') => (await f.request(path)).json();
const edit = (f, slug, change) => {
  const d = JSON.parse(f.db.prepare('SELECT data FROM characters WHERE slug=?').get(slug).data);
  f.db.prepare('UPDATE characters SET data=? WHERE slug=?').run(JSON.stringify({ ...d, ...change }), slug);
};
const SINCE = /&since=/;

test('a patch rebuilds the feed exactly, whatever moved, came or went', () => {
  let s = 7; const rnd = n => (s = (Math.imul(s, 1103515245) + 12345) >>> 0) % n;
  const row = i => ({ slug: 's' + i, text: 'é太\ud83d\ude00\ud83d,\n"},{" ' + rnd(1e6), n: [1, 2] });
  const apply = (body, patch) => {
    const old = Buffer.from(body), out = patch.split('\n').slice(1).map(line => {
      if (line[0] === '{') return Buffer.from(line);
      const [from, length] = line.split(',').map(Number); return old.subarray(from, from + length);
    });
    return '[' + out.join(',') + ']';
  };
  for (let round = 0; round < 400; round++) {
    const before = Array.from({ length: rnd(30) }, (_, i) => row(i)), after = before.slice();
    for (let k = rnd(8); k > 0; k--) {
      const what = rnd(5), at = rnd(after.length + 1);
      if (what === 0) after.splice(at, 1);
      else if (what === 1) after.splice(at, 0, row(100 + k));
      else if (what === 2 && after[at]) after[at] = { ...after[at], text: 'edited ' + rnd(1e6) };
      else if (what === 3) after.reverse();
      else if (after[at]) after.push(after[at]);        // the same row twice
    }
    const a = JSON.stringify(before), b = JSON.stringify(after), old = feedMarks(before, a), now = feedMarks(after, b);
    if (!before.length) assert.equal(old, null);
    if (!old || !now) continue;
    assert.equal(apply(a, feedPatch(unpackMarks(old.buffer), now, b, {})), b, 'round ' + round);
  }
});

test('a returning reader downloads the changed rows and gets the same feed', async t => {
  const f = await server(t), b = browser(f);
  for (const fields of ['card', 'grid']) {
    const path = 'characters.json?fields=' + fields;
    same(await b.visit(path), await truth(f, '/' + path));
    assert.deepEqual(b.asked, ['/' + path], 'a first visit makes the plain request and nothing else');
    // Nothing changed: a few bytes.
    same(await b.visit(path), await truth(f, '/' + path));
    assert.match(b.asked.join(), SINCE); assert.equal(b.asked.length, 1);
  }
  const steps = [
    () => edit(f, 'char-3', { ability: 'Something else entirely.' }),
    () => f.db.exec("UPDATE characters SET status='draft' WHERE slug='char-9'"),
    () => f.insert('characters', 'new-one', { name: 'New One', team: 'demon', ability: 'Fresh.' }),
    // Lent by a collection: no character was saved.
    () => f.insert('collections', 'Set', { id: 'set', displayName: 'Set', include: ['char-5', 'char-6'], curata: true }),
    () => f.db.exec("UPDATE characters SET url_slug='moved/char-12' WHERE slug='char-12'"),
    () => f.db.exec("UPDATE characters SET created_at='2020-01-01 00:00:00' WHERE slug='char-30'"),
    () => f.db.exec("DELETE FROM collections"),
    () => f.db.exec("UPDATE characters SET status='deleted' WHERE slug='char-0'")
  ];
  for (const [i, step] of steps.entries()) {
    const before = JSON.stringify(await truth(f));
    step(); await f.hooks.bumpContentVersion(f.env);
    for (const fields of ['card', 'grid']) {
      const path = 'characters.json?fields=' + fields, got = await b.visit(path);
      same(got, await truth(f, '/' + path), 'step ' + i);
      assert.equal(b.asked.length, 1); assert.match(b.asked[0], SINCE);
      const answer = await (await f.request(b.asked[0], { headers: CHROME })).text(), whole = await (await f.request('/' + path)).text();
      assert.ok(answer.length < whole.length / 4, `step ${i}: ${answer.length} of ${whole.length}`);
    }
    if (i === 3) assert.ok(before !== JSON.stringify(await truth(f)), 'the collection did change its characters');
  }
});

test('a copy several versions old, and two tabs at once', async t => {
  const f = await server(t), b = browser(f);
  await b.visit();
  for (let i = 0; i < 6; i++) { edit(f, 'char-' + i, { ability: 'v' + i }); await f.hooks.bumpContentVersion(f.env); await truth(f); await f.settle(); }
  const one = b.page(), two = b.page();
  const got = await Promise.all([one.json('characters.json?fields=card'), two.json('characters.json?fields=card')]);
  await one.settle(); await two.settle();
  for (const rows of got) same(rows, await truth(f));
  same(await b.visit(), await truth(f));
});

test('everything that can go wrong ends in the whole feed', async t => {
  const f = await server(t), key = ORIGIN + '/characters.json?fields=card';
  const cases = {
    'marks gone': () => f.env.ART.files.clear(),
    'R2 down': () => { f.env.ART.get = async () => { throw new Error('R2 is down'); }; },
    'no R2 at all': () => { f.env.ART = undefined; },
    'marks of another list': () => { for (const o of f.env.ART.files.values()) o.bytes = o.bytes.slice(12); },
    'another feed format': b => { const kept = b.store.get(key); kept.headers.ETag = kept.headers.ETag.replace(/-f\d+/, '-f1'); b.local.set('botc_feed:card', kept.headers.ETag + ' ' + Date.now()); },
    'a copy that is not what it says': b => { const kept = b.store.get(key); kept.body = new TextEncoder().encode(new TextDecoder().decode(kept.body).replace('Name 7', 'Name X')).buffer; },
    'a copy cut short': b => { const kept = b.store.get(key); kept.body = kept.body.slice(0, 900); },
    'the copy evicted': b => b.store.clear(),
    'the connection dropped': b => { b.on = path => SINCE.test(path) && new Response(new ReadableStream({ start(c) { c.enqueue(new Uint8Array([123])); c.error(new Error('dropped')); } })); },
    'an error page': b => { b.on = path => SINCE.test(path) && new Response('Bad gateway', { status: 502 }); },
    'R2 never answers': () => { f.env.ART.get = () => new Promise(() => {}); },
    'the store never answers': b => { b.hang = true; },
    'a copy past its age': b => b.local.set('botc_feed:card', b.local.get('botc_feed:card').replace(/ .*/, ' ' + (Date.now() - 20 * 86400000))),
    'a time nobody can read': b => b.local.set('botc_feed:card', b.local.get('botc_feed:card').replace(/ .*/, '')),
    'an answer that is not a patch': b => { b.on = path => SINCE.test(path) && new Response('{"etag":"x"}\nnonsense'); },
    'most rows changed': () => { for (let i = 0; i < 40; i++) edit(f, 'char-' + i, { ability: 'All new ' + i }); }
  };
  for (const [name, breakIt] of Object.entries(cases)) {
    f.env.ART = bucket();
    const b = browser(f);
    await f.hooks.bumpContentVersion(f.env);
    await b.visit();
    edit(f, 'char-1', { ability: 'Changed for ' + name });
    await f.hooks.bumpContentVersion(f.env);
    breakIt(b);
    same(await b.visit(), await truth(f), name);
    b.on = null; b.hang = false; f.env.ART = f.env.ART || bucket();
    same(await b.visit(), await truth(f), name + ', next visit');
    assert.equal(b.asked.length, 1, name + ': the copy is good again');
  }
});

test('no room, no Cache Storage, a degraded feed', async t => {
  const f = await server(t), b = browser(f);
  await b.visit(); assert.equal(b.store.size, 1);
  b.full = true;
  for (let i = 0; i < 3; i++) {
    edit(f, 'char-1', { ability: 'Full ' + i }); await f.hooks.bumpContentVersion(f.env);
    same(await b.visit(), await truth(f));
    assert.equal(b.store.size + b.local.size, 0, 'nothing half kept');
  }
  const none = browser(f);
  same(await none.visit(undefined, { caches: undefined }), await truth(f));
  assert.deepEqual([none.asked.length, none.store.size, none.local.size], [1, 0, 0]);
  // A feed built without its collections goes into no store.
  await f.hooks.bumpContentVersion(f.env);
  f.state.intercept = ({ sql, value }) => { if (/FROM collections/.test(sql)) throw new Error('D1 is down'); return value; };
  const c = browser(f), rows = await c.visit();
  assert.equal(rows.length, 40); assert.equal(c.store.size, 0);
  f.state.intercept = null;
});

test('drafts are never kept, and never in a change', async t => {
  const f = await server(t), b = browser(f);
  f.insert('characters', 'secret', { name: 'Secret', team: 'demon', ability: 'Hidden.' }, 'draft');
  f.db.exec("INSERT INTO users(id,username,password_hash,is_admin) VALUES(1,'boss','x',1)");
  f.state.sessions.set('sess:a', { userId: 1, username: 'boss', isAdmin: true });
  b.on = path => f.request(path, { headers: { ...CHROME, Cookie: 'botc_session=a' } });
  const drafts = await b.visit('characters.json?fields=card&drafts=1');
  assert.ok(drafts.some(c => c.slug === 'secret'));
  assert.deepEqual([b.store.size, b.local.size], [0, 0]);
  await b.visit(); await f.hooks.bumpContentVersion(f.env); await b.visit();
  assert.match(b.asked[0], SINCE);
  for (const kept of b.store.values()) assert.doesNotMatch(new TextDecoder().decode(kept.body), /secret/i);
});

test('the plain feed keeps its ETag and its 304, and the marks are pruned', async t => {
  const f = await server(t);
  const res = await f.request('/characters.json?fields=grid'), etag = res.headers.get('ETag');
  assert.equal(res.headers.get('Cache-Control'), 'private, max-age=0, must-revalidate');
  assert.equal((await f.request('/characters.json?fields=grid', { headers: { 'If-None-Match': etag } })).status, 304);
  // No other feed answers with a change.
  assert.ok(Array.isArray(await (await f.request('/scripts.json?fields=browse&since=x')).json()));
  assert.ok(Array.isArray(await (await f.request('/characters.json?since=x')).json()));
  await f.settle();
  for (let i = 0; i < 5; i++) await f.env.ART.put('feed-marks/old-' + i, new Uint32Array(3));
  for (const [key, o] of f.env.ART.files) if (/old/.test(key)) o.uploaded = new Date(Date.now() - 20 * 86400000);
  await f.hooks.pruneFeedMarks(f.env);
  assert.deepEqual([...f.env.ART.files.keys()].map(k => k.replace(/-.{16}$/, '')), ['feed-marks/grid']);
});

test('the Script Builder draws from the kept copy and works on objects of its own', async t => {
  const f = await server(t), b = browser(f), card = 'characters.json?fields=card';
  assert.equal(b.page().open(card), null, 'nothing kept: it does what it always did');
  await b.visit();
  const old = await truth(f);
  edit(f, 'char-2', { ability: 'Newer.' }); await f.hooks.bumpContentVersion(f.env);
  const page = b.page(), feed = page.open(card), shared = await page.json(card);
  same(await feed.fast, old);
  const fresh = await feed.rows;
  same(fresh, await truth(f));
  assert.notEqual(fresh[0], shared[0]);
});

test('another tab has just kept a newer copy', async t => {
  const f = await server(t), b = browser(f);
  await b.visit();
  const older = b.local.get('botc_feed:card');
  edit(f, 'char-2', { ability: 'Newer.' }); await f.hooks.bumpContentVersion(f.env);
  await b.visit();
  b.local.set('botc_feed:card', older);
  same(await b.visit(), await truth(f));
  assert.equal(b.asked.length, 2); for (const path of b.asked) assert.match(path, SINCE);
});

test('a copy damaged in the store is caught even when nothing has changed', async t => {
  const f = await server(t), b = browser(f), kept = async () => b.store.get(ORIGIN + '/characters.json?fields=card');
  await b.visit();
  const k = await kept(); k.body = new TextEncoder().encode(new TextDecoder().decode(k.body).replace('Name 7', 'Name X')).buffer;
  same(await b.visit(), await truth(f));
  assert.match(b.asked[0], SINCE); assert.equal(b.asked.length, 2);
  // And the Script Builder does not paint from it.
  const again = await kept(); again.body = again.body.slice(0, 900);
  assert.equal(await b.page().open('characters.json?fields=card').fast, null);
});

test('a page that preloads the grid asks for its changes from the head, once', async t => {
  const f = await server(t), b = browser(f), grid = 'characters.json?fields=grid';
  const document = { baseURI: ORIGIN + '/search', cookie: '', querySelector: q => /data-feed-preload/.test(q) ? {} : null };
  b.page({ document }); assert.equal(b.asked.length, 0, 'no copy: the inline script preloads the whole feed');
  await b.visit(grid);
  edit(f, 'char-2', { ability: 'Newer.' }); await f.hooks.bumpContentVersion(f.env);
  for (const how of ['json', 'open']) {
    b.asked.length = 0;
    const page = b.page({ document });
    assert.equal(b.asked.length, 1); assert.match(b.asked[0], SINCE);
    same(await (how === 'json' ? page.json(grid) : page.open(grid).rows), await truth(f, '/' + grid));
    assert.equal(b.asked.length, 1);
    await page.settle();
  }
});

test('only the five pages that wait on the list load it', async () => {
  const { readdir } = await import('node:fs/promises');
  const root = new URL('../../', import.meta.url), found = [];
  for (const name of await readdir(root)) if (/\.html$/.test(name)) {
    const html = await readFile(new URL(name, root), 'utf8');
    if (/feed-changes\.js"/.test(html)) { found.push(name); assert.match(html, /assets\/data\.js"><\/script>\n<script src="assets\/feed-changes\.js"/, name); }
    assert.equal(/data-feed-preload/.test(html), name === 'search.html', name);
  }
  assert.deepEqual(found.sort(), ['grimoire.html', 'publish-script.html', 'script.html', 'search.html', 'tokens.html']);
});

test('switched off, nothing is asked for, kept or written, and it goes off without a deploy', async t => {
  const f = await server(t), b = browser(f), path = 'characters.json?fields=card';
  f.db.exec("INSERT INTO users(id,username,password_hash,is_admin) VALUES(1,'boss','x',1),(2,'member','x',0)");
  f.state.sessions.set('sess:a', { userId: 1, username: 'boss', isAdmin: true }); f.state.sessions.set('sess:m', { userId: 2, username: 'member' });
  const flip = (on, who = 'a') => f.request('/api/admin/feed-changes', { method: 'POST', headers: { Cookie: 'botc_session=' + who, 'Content-Type': 'application/json' }, body: JSON.stringify({ on }) });
  assert.equal((await flip(true, 'm')).status, 403);
  await b.visit(); assert.equal(b.store.size, 1);
  assert.equal((await flip(false)).status, 200);
  edit(f, 'char-1', { ability: 'After.' }); await f.hooks.bumpContentVersion(f.env);
  const marks = f.env.ART.files.size;
  same(await b.visit(), await truth(f));
  assert.deepEqual([b.store.size, b.local.size], [0, 0], 'the first visit after it goes off clears up');
  for (let i = 0; i < 2; i++) { same(await b.visit(), await truth(f)); assert.deepEqual(b.asked, ['/' + path]); }
  assert.deepEqual([b.store.size, b.local.size, f.env.ART.files.size], [0, 0, marks]);
  assert.equal((await f.request('/' + path + '&since=x', { headers: CHROME })).headers.get('X-Botc-Feed-Changes'), 'off');
  assert.equal((await flip(true)).status, 200);
  await b.visit(); assert.equal(b.store.size, 1);
  // A site that never set it is off.
  const g = await fixture(); t.after(() => g.finish());
  const first = await g.request('/' + path, { headers: CHROME }), tag = first.headers.get('ETag');
  assert.equal(first.headers.get('X-Botc-Feed-Changes'), 'off');
  // A 304 has to say it too, or the browser goes by its stored copy's "on".
  if (tag) assert.equal((await g.request('/' + path, { headers: { ...CHROME, 'If-None-Match': tag } })).headers.get('X-Botc-Feed-Changes'), 'off');
});

test('a long run of real saves, drafts, deletes, renames and collection edits stays byte for byte the feed', async t => {
  const f = await server(t, 30);
  f.db.exec("INSERT INTO users(id,username,password_hash,is_admin) VALUES(1,'boss','x',1)");
  f.state.sessions.set('sess:a', { userId: 1, username: 'boss', isAdmin: true });
  const post = async (path, body) => {
    const res = await f.request(path, { method: 'POST', headers: { Cookie: 'botc_session=a', 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const out = await res.json(); done[path + ' ' + res.status] = (done[path + ' ' + res.status] || 0) + 1; return out;
  };
  const done = {};
  let s = 20261226; const rnd = n => (s = (Math.imul(s, 1103515245) + 12345) >>> 0, (s >>> 8) % n);
  const character = (slug, extra) => ({ slug, name: slug.replace(/-/g, ' '), team: ['townsfolk', 'demon', 'minion'][rnd(3)], art: 'art/' + slug + '.png',
    ability: ['Each night, choose a player:\n they learn "nothing".', 'Médium 太一 \ud83d\ude00', 'You start knowing ,\n [x].'][rnd(3)] + rnd(1e6), creator: 'Boss', status: 'published', ...extra });
  const slugs = Array.from({ length: 30 }, (_, i) => 'char-' + i), collections = ['alpha', 'beta'];
  const pick = () => slugs[rnd(slugs.length)];
  // One reader comes often, one now and then, one hardly ever.
  const readers = [{ b: browser(f), every: 1 }, { b: browser(f), every: 5 }, { b: browser(f), every: 17 }];
  for (const { b } of readers) for (const fields of ['card', 'grid']) await b.visit('characters.json?fields=' + fields);
  let small = 0, whole = 0;
  for (let i = 0; i < 120; i++) {
    const what = rnd(10), slug = pick();
    if (what < 3) await post('/api/character', character(slug));
    else if (what === 3) { const fresh = 'made-' + i; slugs.push(fresh); await post('/api/character', character(fresh, { _new: true })); }
    else if (what === 4) await post('/api/character', character(slug, { name: 'Renamed ' + rnd(99) }));
    else if (what === 5) await post('/api/publish', { type: 'character', slug, status: rnd(2) ? 'draft' : 'published' });
    else if (what === 6) await post('/api/delete', { type: 'character', slug });
    else if (what === 7) await post('/api/character', character('draft-' + i, { status: 'draft', ability: 'PRIVATE ' + i }));
    else { const id = collections[rnd(2)]; await post('/api/collection', { id, displayName: id, name: id, status: 'published', include: [pick(), pick(), pick()], match: [], synopsis: 's' + rnd(9) });
      if (rnd(2)) await post('/api/admin/curata', { type: 'collection', slug: id, on: !!rnd(2) }); }
    await f.settle();
    for (const { b, every } of readers) if (i % every === 0) for (const fields of ['card', 'grid']) {
      const path = 'characters.json?fields=' + fields, got = await b.visit(path);
      const plain = await (await f.request('/' + path)).text();
      assert.ok(JSON.stringify(got) === JSON.stringify(JSON.parse(plain)), 'step ' + i + ' ' + fields);
      const kept = new TextDecoder().decode(b.store.get(ORIGIN + '/' + path).body);
      assert.ok(kept === plain, 'step ' + i + ' ' + fields + ': the kept copy is the feed byte for byte');
      assert.doesNotMatch(kept, /PRIVATE/);
      if (b.asked.length === 1 && SINCE.test(b.asked[0])) small++; else whole++;
    }
  }
  for (const path of ['/api/character', '/api/collection', '/api/publish', '/api/delete', '/api/admin/curata']) assert.ok(done[path + ' 200'] > 3, path + ' ' + JSON.stringify(done));
  assert.ok(small > 250 && whole === 0, small + ' changes, ' + whole + ' whole');
});

test('Safari and Firefox get exactly what they got, switched on or off', async t => {
  const f = await server(t), path = 'characters.json?fields=card', all = async (url, headers) => {
    const res = await f.request(url, { headers }); return { status: res.status, headers: [...res.headers].filter(h => h[0] !== 'server-timing'), body: await res.text() };
  };
  await b0(); async function b0() { const b = browser(f); await b.visit(); }   // a Chromium reader has made copies and marks
  const etag = (await f.request('/' + path)).headers.get('ETag');
  edit(f, 'char-1', { ability: 'Newer.' }); await f.hooks.bumpContentVersion(f.env);
  const ask = async () => [await all('/' + path, {}), await all('/' + path, { 'If-None-Match': etag }), await all('/characters.json?fields=grid', {}),
    // Even one that asks: the server decides who is on the list.
    await all('/' + path + '&since=' + encodeURIComponent(etag), {}), await all('/' + path + '&since=' + encodeURIComponent(etag), { 'Sec-CH-UA': '"Safari";v="26"' })];
  const on = await ask();
  assert.doesNotMatch(JSON.stringify(on.map(r => r.headers)), /feed-changes/i);
  assert.equal(on[0].body, JSON.stringify(JSON.parse(on[0].body)), 'the feed as JSON.stringify writes it, as it always was');
  for (const i of [3, 4]) assert.equal(on[i].body, on[0].body);
  f.db.exec("UPDATE settings SET value='0' WHERE key='feed_changes'"); await f.hooks.bumpContentVersion(f.env);
  const off = await ask(), tagless = r => JSON.stringify(r).replace(/-v[\w.-]+-h/g, '-h');
  assert.equal(tagless(off), tagless(on));
  // In the page the script stops before it reads, asks or keeps anything.
  f.db.exec("UPDATE settings SET value='1' WHERE key='feed_changes'"); await f.hooks.bumpContentVersion(f.env);
  const b = browser(f); b.chrome = false;
  assert.equal(b.page().open, undefined);
  for (let i = 0; i < 2; i++) { same(await b.visit(), await truth(f)); assert.deepEqual([b.asked, b.store.size, b.local.size], [['/' + path], 0, 0]); }
});
