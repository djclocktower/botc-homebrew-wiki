// The character feed as a change from the copy a browser already holds
// (worker/feed-patch.js, load() in assets/data.js). Whatever happens, what the
// page is given has to be what the plain feed would have given it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { fixture } from './worker-fixture.mjs';
import { feedText, feedRows, feedPatch, packMarks, unpackMarks } from '../../worker/feed-patch.js';

const DATA_JS = await readFile(new URL('../../assets/data.js', import.meta.url), 'utf8');
const ORIGIN = 'https://botchomebrew.wiki';
const same = (a, b, note) => assert.ok(JSON.stringify(a) === JSON.stringify(b), note || 'not the same feed');

function bucket() {
  const files = new Map();
  return {
    files,
    async put(key, value) { files.set(key, { bytes: Uint8Array.from(value), uploaded: new Date() }); },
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
  for (let i = 0; i < count; i++) f.insert('characters', 'char-' + i, { name: 'Name ' + i, team: 'townsfolk',
    ability: 'Each night, choose ' + i + ' players:\n"},{\\" [1,2] 太一 \ud83d\ude00 ,\\n', creator: 'Someone', tags: 'Information', jinxes: [{ id: 'imp', reason: 'x' }] });
  return f;
}
// One browser: its Cache Storage and localStorage outlive its pages.
function browser(f) {
  const store = new Map(), local = new Map(), asked = [], b = { store, local, asked, full: false, on: null };
  b.page = extra => {
    const timers = [];
    const context = vm.createContext({
      window: { addEventListener() {}, crypto }, crypto, URL, Response, TextEncoder, TextDecoder, Uint8Array, Promise, console,
      location: new URL(ORIGIN + '/search'), setTimeout: fn => timers.push(fn),
      document: { baseURI: ORIGIN + '/search', cookie: '', querySelector: () => null },
      localStorage: { getItem: k => local.has(k) ? local.get(k) : null, setItem: (k, v) => local.set(k, String(v)), removeItem: k => local.delete(k) },
      caches: { async open() { return {
        async match(k) { const r = store.get(k); return r && new Response(r.body, { headers: r.headers }); },
        async put(k, r) {
          const body = await r.arrayBuffer();
          if (b.full) throw new Error('QuotaExceededError');
          store.set(k, { body, headers: { ETag: r.headers.get('ETag') } });
        } }; } },
      fetch: async (url, options) => {
        const path = String(url).replace(ORIGIN, '');
        asked.push(path);
        const answer = b.on && await b.on(path, options);
        return answer || f.request(path);
      }, ...extra });
    vm.runInContext(DATA_JS, context);
    return { json: context.window.BotcData.json, feed: context.window.BotcData.feed,
      async settle() { for (let i = 0; i < 5; i++) { timers.splice(0).forEach(fn => fn()); await new Promise(r => setTimeout(r, 2)); } await f.settle(); } };
  };
  b.visit = async (path = 'characters.json?fields=card', extra) => {
    asked.length = 0;
    const page = b.page(extra), rows = await page.json(path);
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
  const row = i => ({ slug: 's' + i, text: 'a,\n"},{" ' + rnd(1e6), n: [1, 2] });
  const apply = (body, patch) => {
    const old = body.slice(2, -2).split(',\n'), out = [];
    for (const line of patch.split('\n').slice(1)) {
      if (line[0] === '{') { out.push(line); continue; }
      const [from, count] = line.split(',').map(Number); out.push(...old.slice(from, from + count));
    }
    return out.length ? '[\n' + out.join(',\n') + '\n]' : '[]';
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
    const a = feedText(before), b = feedText(after);
    same(JSON.parse(b), after);
    const marks = unpackMarks(packMarks(feedRows(a).marks).slice().buffer);
    if (!before.length) { assert.equal(marks, null); continue; }
    assert.equal(apply(a, feedPatch(marks, b, feedRows(b), {})), b, 'round ' + round);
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
      const answer = await (await f.request(b.asked[0])).text(), whole = await (await f.request('/' + path)).text();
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
    'marks of another list': () => { for (const o of f.env.ART.files.values()) o.bytes = o.bytes.slice(4); },
    'another feed format': b => { const kept = b.store.get(key); kept.headers.ETag = kept.headers.ETag.replace(/-f\d+/, '-f1'); b.local.set('botc_feed:card', kept.headers.ETag); },
    'a copy that is not what it says': b => { const kept = b.store.get(key); kept.body = new TextEncoder().encode(new TextDecoder().decode(kept.body).replace('Name 7', 'Name X')).buffer; },
    'a copy cut short': b => { const kept = b.store.get(key); kept.body = kept.body.slice(0, 900); },
    'the copy evicted': b => b.store.clear(),
    'the connection dropped': b => { b.on = path => SINCE.test(path) && new Response(new ReadableStream({ start(c) { c.enqueue(new Uint8Array([123])); c.error(new Error('dropped')); } })); },
    'an error page': b => { b.on = path => SINCE.test(path) && new Response('Bad gateway', { status: 502 }); },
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
    b.on = null; f.env.ART = f.env.ART || bucket();
    same(await b.visit(), await truth(f), name + ', next visit');
    assert.equal(b.asked.length, 1, name + ': the copy is good again');
  }
});

test('no room, no Cache Storage, a degraded feed', async t => {
  const f = await server(t), b = browser(f);
  await b.visit();
  b.full = true;
  for (let i = 0; i < 3; i++) {
    edit(f, 'char-1', { ability: 'Full ' + i }); await f.hooks.bumpContentVersion(f.env);
    same(await b.visit(), await truth(f));
    assert.equal(b.asked.length, 1, 'the older copy still serves');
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
  b.on = path => f.request(path, { headers: { Cookie: 'botc_session=a' } });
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
  for (let i = 0; i < 5; i++) await f.env.ART.put('feed-marks/old-' + i, new Uint8Array(4));
  for (const [key, o] of f.env.ART.files) if (/old/.test(key)) o.uploaded = new Date(Date.now() - 20 * 86400000);
  await f.hooks.pruneFeedMarks(f.env);
  assert.deepEqual([...f.env.ART.files.keys()].map(k => k.replace(/-.{16}$/, '')), ['feed-marks/grid']);
});

test('the Script Builder draws from the kept copy and works on objects of its own', async t => {
  const f = await server(t), b = browser(f);
  await b.visit();
  const old = await truth(f);
  edit(f, 'char-2', { ability: 'Newer.' }); await f.hooks.bumpContentVersion(f.env);
  const page = b.page(), feed = page.feed('characters.json?fields=card'), shared = await page.json('characters.json?fields=card');
  same(await feed.fast, old);
  const fresh = await feed.fresh;
  same(fresh, await truth(f));
  assert.notEqual(fresh[0], shared[0]);
  assert.equal(await browser(f).page().feed('characters.json?fields=card').fast, null);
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

test('a page that preloads the grid asks for its changes from the head, once', async t => {
  const f = await server(t), b = browser(f), grid = 'characters.json?fields=grid';
  const document = { baseURI: ORIGIN + '/search', cookie: '', querySelector: q => /data-feed-preload/.test(q) ? {} : null };
  b.page({ document }); assert.equal(b.asked.length, 0, 'no copy: the inline script preloads the whole feed');
  await b.visit(grid);
  edit(f, 'char-2', { ability: 'Newer.' }); await f.hooks.bumpContentVersion(f.env);
  for (const how of ['json', 'feed']) {
    b.asked.length = 0;
    const page = b.page({ document });
    assert.equal(b.asked.length, 1); assert.match(b.asked[0], SINCE);
    same(await (how === 'json' ? page.json(grid) : page.feed(grid).fresh), await truth(f, '/' + grid));
    assert.equal(b.asked.length, 1);
    await page.settle();
  }
  for (const name of ['search', 'script', 'all-characters', 'team', 'tag']) {
    const html = await readFile(new URL('../../' + name + '.html', import.meta.url), 'utf8');
    assert.match(html, /<script data-feed-preload>[^\n]*botc_feed:grid[^\n]*\n<script src="assets\/data\.js">/, name);
    assert.doesNotMatch(html, /<link rel="preload" href="characters/, name);
  }
});
