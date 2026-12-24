import test from 'node:test';
import assert from 'node:assert/strict';
import { startWiki } from '../shoot.mjs';

/* The local wiki shoot.mjs takes pictures of (the pictures need a browser and
   are not tested here). */
test('the local wiki serves pages, the working copy of assets, sign-in, saves and uploads', async t => {
  const wiki = await startWiki(); t.after(() => wiki.stop());
  const get = (path, as) => fetch(wiki.origin + path, { headers: as ? { Cookie: 'botc_session=' + as } : {} });
  for (const path of ['/', '/all-characters', '/script', '/c/test-set/jackal', '/s/fall-of-rome', '/collection/' + wiki.slugs.collection, '/news/hello', '/p/guide', '/rules']) {
    assert.equal((await get(path)).status, 200, path);
  }
  assert.equal((await get('/no-such-page')).status, 404);
  // The hashed name a page prints is the working copy's file, bytes intact.
  const html = await (await get('/c/test-set/jackal')).text();
  const css = html.match(/assets\/immutable\/styles\.[0-9a-f]{20}\.css/)[0];
  assert.equal(await (await get('/' + css)).text(), await (await get('/assets/styles.css')).text());
  const png = Buffer.from(await (await get('/assets/art/jackal.png')).arrayBuffer());
  assert.equal(png.subarray(1, 4).toString(), 'PNG');
  assert.equal((await get('/migration/schema.sql')).status, 404);
  // Signed in, a save from the page's own origin goes through.
  assert.equal((await (await get('/api/me', 'member')).json()).username, 'member');
  assert.equal((await (await get('/api/me', 'admin')).json()).isAdmin, true);
  const { data } = await (await get('/api/page?type=character&slug=jackal', 'member')).json();
  const saved = await fetch(wiki.origin + '/api/character', { method: 'POST', headers: { Cookie: 'botc_session=member', Origin: wiki.origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ ...data, slug: 'jackal', ability: 'Each day, bark.', status: 'published' }) });
  assert.equal(saved.status, 200, await saved.clone().text());
  assert.match(await (await get('/c/test-set/jackal')).text(), /Each day, bark\./);
  await wiki.env.ART.put('art/new.png', png, { httpMetadata: { contentType: 'image/png' } });
  assert.equal((await get('/assets/art/new.png')).headers.get('content-type'), 'image/png');
});
