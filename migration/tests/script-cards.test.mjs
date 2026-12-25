// One script's rows of the card feed (/characters.json?fields=card&script=),
// and the two pages that open on it instead of the whole feed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fixture } from './worker-fixture.mjs';

const FEED = '/characters.json?fields=card';
const one = key => FEED + '&script=' + encodeURIComponent(key);
const source = path => readFile(new URL('../../' + path, import.meta.url), 'utf8');

async function wiki(t) {
  const f = await fixture(); t.after(() => f.finish());
  f.db.exec('ALTER TABLE scripts ADD COLUMN custom_url TEXT');
  for (let i = 0; i < 300; i++) {
    f.insert('characters', 'c' + i, { name: 'C' + i, team: 'minion', ability: 'Ability ' + i, tips: ['long'], tags: 'Poison', editors: [{ id: 1 }], status: 'published' });
  }
  f.insert('characters', 'hidden', { name: 'Hidden', ability: 'x' }, 'draft');
  f.insert('collections', 'gold', { id: 'gold', displayName: 'Gold', curata: true, include: ['c7', 'c250'] });
  return f;
}
// What the whole feed says about a roster, as the bytes it says it in.
async function fromWhole(f, roster) {
  const rows = JSON.parse(await (await f.request(FEED)).text());
  return JSON.stringify(rows.filter(c => roster.includes(c.slug)));
}

test('a script\'s rows are the whole card feed\'s own bytes, and read by key', async t => {
  const f = await wiki(t);
  const roster = ['off-imp', 'c250', 'c7', 'c7', 'hidden', 'gone', 'c3'];
  f.insert('scripts', 'mine', { name: 'Mine', characters: roster, customUrl: 'my-address' });
  f.db.exec("UPDATE scripts SET custom_url='my-address'");
  const want = await fromWhole(f, roster);
  assert.equal(JSON.parse(want).length, 3);
  assert.match(want, /"curataFrom":"Gold"/);
  assert.match(want, /"appearsInFrom"/);

  f.calls.length = 0;
  const r = await f.request(one('mine'));
  assert.equal(await r.text(), want);
  assert.equal(f.calls.filter(c => /FROM characters WHERE status='published' ORDER BY rowid/.test(c.sql)).length, 0, 'the whole table was read');
  assert.equal(await (await f.request(one('my-address'))).text(), want);

  // 170 characters is more than one read of D1's 100 values: still in feed order.
  const many = Array.from({ length: 170 }, (_, i) => 'c' + (299 - i));
  f.insert('scripts', 'long', { name: 'Long', characters: many });
  assert.equal(await (await f.request(one('long'))).text(), await fromWhole(f, many));
  // Nobody of this wiki's on it.
  f.insert('scripts', 'official', { name: 'Official', characters: ['off-imp'] });
  assert.equal(await (await f.request(one('official'))).text(), '[]');
});

test('a draft script answers exactly as one that does not exist', async t => {
  const f = await wiki(t);
  f.insert('scripts', 'secret', { name: 'Secret', characters: ['c1'], customUrl: 'secret-address' }, 'draft');
  f.insert('scripts', 'dead', { name: 'Dead', characters: ['c1'] }, 'deleted');
  f.db.exec("UPDATE scripts SET custom_url='secret-address' WHERE slug='secret'");
  const said = [];
  for (const key of ['nothing-here', 'secret', 'secret-address', 'dead']) {
    const r = await f.request(one(key));
    said.push(r.status + JSON.stringify([...r.headers]) + await r.text());
  }
  assert.match(said[0], /^404/);
  assert.equal(new Set(said).size, 1, said.join('\n'));
});

test('a repeat visit is a 304 until the roster or a character changes', async t => {
  const f = await wiki(t);
  f.insert('scripts', 'mine', { name: 'Mine', characters: ['c1'] });
  const tag = (await f.request(one('mine'))).headers.get('etag');
  const again = () => f.request(one('mine'), { headers: { 'If-None-Match': tag } });
  f.calls.length = 0;
  assert.equal((await again()).status, 304);
  assert.equal(f.calls.filter(c => /FROM characters/.test(c.sql)).length, 0);
  // The roster is read as saved, with no wait for a version to move.
  f.db.prepare("UPDATE scripts SET data=? WHERE slug='mine'").run(JSON.stringify({ name: 'Mine', characters: ['c1', 'c2'] }));
  const now = await again();
  assert.equal(now.status, 200);
  assert.equal((await now.json()).length, 2);
  const next = now.headers.get('etag');
  await f.hooks.bumpContentVersion(f.env, 'character');
  assert.notEqual((await f.request(one('mine'))).headers.get('etag'), next);
});

test('an answer missing something is an error or is not kept, never a short one', async t => {
  const f = await wiki(t);
  f.insert('scripts', 'mine', { name: 'Mine', characters: ['c7'] });
  f.state.intercept = ({ sql, value }) => { if (/FROM collections/.test(sql)) throw new Error('down'); return value; };
  const r = await f.request(one('mine'));
  assert.equal(r.headers.get('cache-control'), 'no-store');
  assert.equal(r.headers.get('etag'), null);
  assert.equal((await r.json()).length, 1);
  f.state.intercept = ({ sql, value }) => { if (/FROM characters/.test(sql)) throw new Error('down'); return value; };
  assert.equal((await f.safeRequest(one('mine'))).status, 500);
});

// The two pages, each with only its loading code cut out and run.
const cut = (text, from, to) => { const a = text.indexOf(from), b = text.indexOf(to, a); assert.ok(a >= 0 && b > a, from); return text.slice(a, b); };

test('the Grimoire opens a script on its own rows, and on the whole feed when they do not come', async () => {
  const code = cut(await source('assets/grimoire.js'), '  function loadWiki()', '  function isStory(');
  const open = async answers => {
    const asked = [];
    const json = path => { asked.push(path); return answers[path] ? Promise.resolve(answers[path]) : Promise.reject(new Error('404')); };
    const got = await new Function('json', 'makeRole', 'var wikiBySlug = null;' + code +
      'return loadScriptChars("a b").then(function (find) { return { find: find, all: wikiBySlug }; });')(json, c => c.slug + '!');
    return { ...got, asked };
  };
  const small = 'characters.json?fields=card&script=a%20b', whole = 'characters.json?fields=card';
  const good = await open({ [small]: [{ slug: 'imp' }], [whole]: [] });
  assert.deepEqual(good.asked, [small]);
  assert.equal(good.find('imp'), 'imp!');
  assert.equal(good.find('constructor'), null);
  const bad = await open({ [whole]: [{ slug: 'imp' }] });
  assert.deepEqual(bad.asked, [small, whole]);
  assert.ok(!bad.find && bad.all.imp);
});

test('the Grimoire takes the whole feed when its own rows leave somebody out', async () => {
  const code = cut(await source('assets/grimoire.js'), "    if (d.kind === 'wiki' && d.slug) {", '    return Promise.resolve(editionScript(');
  const open = (rows, roster, wholeUp) => {
    let all = 0;
    const find = s => rows.includes(s) ? 'small ' + s : null;
    return new Function('d', 'loadScriptChars', 'json', 'fetch', 'list', 'loadWiki', 'rosterScript', code)(
      { kind: 'wiki', slug: 'a' }, async () => find, async () => [{ slug: 'a', characters: roster }], async () => ({ ok: false }), v => v || [],
      async () => { all++; if (!wholeUp) throw new Error('down'); },
      (base, slugs, f) => ({ all, got: slugs.map(s => f ? f(s) : 'whole ' + s) }));
  };
  assert.deepEqual(await open(['b'], ['b', 'off-imp'], true), { all: 0, got: ['small b', null] });
  assert.deepEqual(await open(['b'], ['b', 'c'], true), { all: 1, got: ['whole b', 'whole c'] });
  assert.deepEqual(await open(['b'], ['b', 'c'], false), { all: 1, got: ['small b', null] });
});

test('the script editor asks for the whole feed only for somebody it cannot name', async () => {
  const html = await source('publish-script.html');
  const code = cut(html, '    var allLoaded = null, haveAll', '    // ── the roster, in the order');
  const asked = [];
  let answer = () => Promise.reject(new Error('down'));
  const page = new Function('window', 'var bySlug = Object.create(null), script = ["a"]; function getScript() { return script; }' + code +
    'return { ready: rosterReady, add: addChars, set: function (s) { script = s; }, by: bySlug };')({ BotcData: { json: p => { asked.push(p); return answer(); } } });
  page.add([{ slug: 'a' }]);
  await page.ready();
  assert.equal(asked.length, 0);
  page.set(['a', 'b']);
  await assert.rejects(page.ready(), /Nothing was saved/);
  // A failure is not kept: the next save asks again.
  answer = () => Promise.resolve([{ slug: 'a' }, { slug: 'b' }]);
  await page.ready();
  assert.ok(page.by.b);
  // Somebody the wiki does not have costs one whole feed, not one a press.
  page.set(['a', 'b', 'gone']);
  await page.ready();
  assert.equal(asked.length, 2);
  // A character added in another tab: the roster is not rearranged until the
  // answer is in, or its place in the script would be lost.
  const moves = [], told = [];
  const busy = new Function('window', 'renderSummary', 'pubStatus', 'esc', 'var bySlug = Object.create(null); function getScript() { return ["new"]; }' + code +
    'return { waiting: waiting, add: addChars };')({ BotcData: { json: () => answer() } }, () => moves.push(1), (k, m) => told.push(m), String);
  busy.add([null, {}, { slug: 'old' }]);
  answer = () => Promise.reject(new Error('down'));
  assert.equal(busy.waiting(), true);
  await new Promise(r => setTimeout(r));
  assert.equal(moves.length, 0); assert.match(told[0], /Could not load/);
  answer = () => Promise.resolve([]);
  assert.equal(busy.waiting(), true);
  await new Promise(r => setTimeout(r));
  assert.equal(moves.length, 1);
  assert.equal(busy.waiting(), false);   // the wiki does not have it: as before
  assert.match(html, /function moveChar\(i, dir\)\{\s*if \(waiting\(\)\) return;/);
  assert.match(html, /\|\| waiting\(\)\) return;\s*setScript\(window\.sortRosterSAO/);
  // Both doors to a save or a form wait for it.
  assert.match(html, /var chain = rosterReady\(\)/);
  assert.match(html, /rosterReady\(res\.data\.characters \|\| \[\]\)/);
});
