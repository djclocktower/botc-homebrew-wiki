import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { fixture } from './worker-fixture.mjs';
import { BARNACLE, BARNACLE_ODDS, BARNACLE_PATH } from '../../worker/big-barnacle.js';

/* The hidden page: a 404 to anybody who has not been let in, in no list, and
   three ways to be let in. */
const open = { headers: { Cookie: 'x=1; botc_crab=1' } };

test('the page is a 404 without the cookie and a character page with it', async t => {
  const f = await fixture(); t.after(() => f.finish());
  for (const headers of [{}, { Cookie: 'botc_crab=10' }]) {
    const no = await f.request(BARNACLE_PATH, { headers });
    assert.equal(no.status, 404); assert.doesNotMatch(await no.text(), /Big Barnacle/);
  }
  const res = await f.request(BARNACLE_PATH, open);
  const html = await res.text();
  assert.equal(res.status, 200); assert.equal(res.headers.get('Cache-Control'), 'no-store');
  assert.match(html, /noindex/); assert.match(html, /Other demons on the script\.\]/);
  assert.match(html, /big-barnacle\/icon-v1\.webp/);
  assert.equal((await f.request(BARNACLE_PATH)).status, 404, 'the page was never cached for everybody');
});

test('no feed, search or sitemap names it', async t => {
  const f = await fixture(); t.after(() => f.finish());
  f.insert('characters', 'imp-ish', { name: 'Impish', ability: 'x', team: 'demon' });
  for (const path of ['/characters.json', '/characters.json?fields=grid', '/api/search-index', '/sitemap.xml', '/all-characters']) {
    assert.doesNotMatch(await (await f.request(path, open)).text(), /big.?barnacle|crab-overlord/i, path);
  }
});

test('/random leads there one time in a thousand, and lets you in', async t => {
  const f = await fixture(); t.after(() => f.finish());
  f.insert('characters', 'imp-ish', { name: 'Impish', ability: 'x', team: 'demon' });
  assert.equal(BARNACLE_ODDS, 1 / 1000);
  const real = Math.random; t.after(() => { Math.random = real; });
  Math.random = () => .0009;
  const lucky = await f.request('/random');
  assert.equal(lucky.status, 302); assert.equal(new URL(lucky.headers.get('Location')).pathname, BARNACLE_PATH);
  assert.match(lucky.headers.get('Set-Cookie'), /^botc_crab=1;/);
  Math.random = () => .001;
  assert.doesNotMatch((await f.request('/random')).headers.get('Location'), /barnacle/);
});

test('its name or its whole ability is heard, and nothing else is', async () => {
  const src = await readFile(new URL('../../assets/data.js', import.meta.url), 'utf8');
  const from = src.indexOf('var HEARD'), body = src.slice(from, src.indexOf('// Forget the answer', from));
  const went = [], box = { document: {}, location: { assign: u => went.push(u), replace: u => went.push('replace ' + u) } };
  const hears = vm.runInNewContext('(function(){' + body + 'return hears})()', box);
  for (const no of ['', 'Barnacle', 'Big Barnacle 2', 'big', 'Impish', BARNACLE.ability.slice(0, 400), BARNACLE.ability + ' x', 'a'.repeat(5000)]) assert.equal(hears(no), false, no);
  assert.deepEqual(went, []);
  for (const yes of ['Big Barnacle', ' big  barnacle!', 'Big Barncle', BARNACLE.ability, BARNACLE.ability.replace(/['"]/g, '\u2019').toUpperCase()]) assert.equal(hears(yes), true, yes);
  assert.equal(hears('Big Barnacle', true), true);
  assert.deepEqual(went, [...Array(5).fill(BARNACLE_PATH), 'replace ' + BARNACLE_PATH]);
  assert.match(box.document.cookie, /^botc_crab=1; path=\//);
});

test('the script\u2019s files are all there', async () => {
  const js = await readFile(new URL('../../assets/big-barnacle.js', import.meta.url), 'utf8');
  for (const m of js.matchAll(/ART \+ '([^']+)'/g)) await readFile(new URL('../../assets/big-barnacle/' + m[1], import.meta.url));
});
