import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fixture } from './worker-fixture.mjs';

const require = createRequire(import.meta.url);
const PageRender = require('../../assets/render-page.js');

const post = (id, body) => ({
  method: 'POST',
  headers: { Cookie: 'botc_session=user-' + id, 'Content-Type': 'application/json' },
  body: JSON.stringify(body)
});

test('complexity: 0 to 5 in halves, anything else is not set', () => {
  const v = PageRender.complexityValue;
  assert.equal(v('3.5'), 3.5);
  assert.equal(v(0), 0);
  assert.equal(v('0'), 0);
  assert.equal(v(5), 5);
  for (const bad of ['', null, undefined, '5.5', -0.5, 1.25, 'x', true, NaN, Infinity]) {
    assert.equal(v(bad), null, String(bad));
  }
});

test('a script page shows the Storyteller and player complexity it was saved with', async t => {
  const f = await fixture();
  t.after(() => f.finish());
  f.db.prepare("INSERT INTO users(id,username,password_hash) VALUES(1,'user-1','')").run();
  f.state.sessions.set('sess:user-1', { userId: 1, username: 'user-1' });

  let r = await f.request('/api/script', post(1, {
    slug: 'rated', name: 'Rated', author: 'user-1', characters: [], status: 'published',
    stComplexity: '3.5', playerComplexity: '0', difficulty: 'veteran'
  }));
  assert.equal(r.status, 200, await r.clone().text());
  const row = f.db.prepare("SELECT data FROM scripts WHERE slug='rated'").get();
  const d = JSON.parse(row.data);
  assert.equal(d.stComplexity, 3.5);
  assert.equal(d.playerComplexity, 0);
  assert.ok(!('difficulty' in d), 'difficulty is retired');
  const html = await (await f.request('/s/rated')).text();
  assert.match(html, /<dt>Storyteller complexity:<\/dt><dd><span class="sv-cx" role="img" aria-label="3\.5 out of 5">/);
  assert.doesNotMatch(html, /Difficulty|Veteran/);
  assert.match(html, /<dt>Player complexity:<\/dt><dd><span class="sv-cx" role="img" aria-label="0 out of 5">/);

  // Out of range or unset: no key, no row.
  r = await f.request('/api/script', post(1, {
    slug: 'unrated', name: 'Unrated', author: 'user-1', characters: [], status: 'published',
    stComplexity: '7', playerComplexity: ''
  }));
  assert.equal(r.status, 200, await r.clone().text());
  const d2 = JSON.parse(f.db.prepare("SELECT data FROM scripts WHERE slug='unrated'").get().data);
  assert.ok(!('stComplexity' in d2) && !('playerComplexity' in d2), JSON.stringify(d2));
  assert.doesNotMatch(await (await f.request('/s/unrated')).text(), /complexity/i);
});
