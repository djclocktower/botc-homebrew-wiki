/* Back to a list from memory: which answers allow it, and what makes the
   page load again (listResponse in worker.js, backToList in data.js). */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { fixture } from './worker-fixture.mjs';

test('only whole lists, and only to Chromium, may be kept for Back', async t => {
  const f = await fixture(); t.after(() => f.finish());
  f.insert('characters', 'open', { slug: 'open', name: 'Open', team: 'demon', ability: 'x', tags: 'Death', art: 'art/open.png' });
  f.insert('scripts', 'demo', { slug: 'demo', name: 'Demo', characters: ['open'] });
  const get = async (path, headers = { 'Sec-CH-UA': '"Chromium"' }, method = 'GET') => {
    const r = await f.safeRequest(path, { method, headers: { Cookie: 'botc_session=x', ...headers } }); await f.settle();
    assert.equal(r.status, 200, path);
    return [r.headers.get('Cache-Control'), r.headers.get('Vary'), /page;desc="([^"]+)"/.exec(r.headers.get('Server-Timing') || '')?.[1]];
  };
  for (const path of ['/all-characters', '/team?t=demon', '/tag?t=Death']) {
    const miss = await get(path), hit = await get(path);
    assert.deepEqual(miss.slice(0, 2), ['private, no-cache', '*'], path);
    assert.ok(miss[2]);
    assert.deepEqual(hit, miss);
    assert.deepEqual(await get(path, undefined, 'HEAD'), miss, 'a HEAD names the same version');
    assert.deepEqual(await get(path, {}), ['no-store', null, undefined], 'Safari and Firefox: as before');
    await f.hooks.bumpContentVersion(f.env, 'character');
    assert.notEqual((await get(path, undefined, 'HEAD'))[2], miss[2], 'any edit moves it');
  }
  for (const path of ['/c/test-set/open', '/s/demo']) assert.deepEqual(await get(path), ['no-store', null, undefined], path);
});

async function page({ version = 'v1' } = {}) {
  const src = await readFile(new URL('../../assets/data.js', import.meta.url), 'utf8');
  const on = {}, store = new Map(), live = { version, heads: 0 }, style = {};
  const document = { cookie: 'botc_li=1', baseURI: 'https://x/', body: {}, addEventListener() {}, dispatchEvent() {}, querySelector: () => null,
    documentElement: { style, setAttribute() {}, removeAttribute() {}, hasAttribute: () => false } };
  const storage = { getItem: k => store.get(k) ?? null, setItem: (k, v) => { store.set(k, String(v)); }, removeItem: k => { store.delete(k); } };
  const nav = { type: 'navigate', transferSize: 5000, serverTiming: version ? [{ name: 'page', description: version }] : [] };
  const p = { document, store, live, nav, style, reloads: 0 };
  const window = { document, addEventListener: (ev, fn) => (on[ev] ||= []).push(fn) };
  vm.runInNewContext(src, { window, document, localStorage: storage, sessionStorage: storage, URL, setTimeout, CustomEvent: class {}, history: {},
    performance: { getEntriesByType: () => [nav] }, location: { pathname: '/all-characters', href: 'https://x/all-characters', protocol: 'https:', reload() { p.reloads++; } },
    fetch: async (url, o) => {
      if (o?.method !== 'HEAD' || live.version === null) throw new Error('no network');
      live.heads++;
      return { headers: { get: () => live.version && 'page;desc="' + live.version + '"' } };
    } });
  const fire = (ev, e = {}) => { let stop = false; e.stopImmediatePropagation = () => { stop = true; };
    for (const fn of on[ev] || []) { fn(e); if (stop) break; } };
  p.leave = () => fire('pagehide');
  p.back = async (persisted = true) => { fire('pageshow', { persisted }); await new Promise(r => setTimeout(r, 2)); };
  return p;
}

test('a list back from memory loads again when, and only when, something changed', async () => {
  for (const [what, change, reloads, hidden] of [
    ['nothing', () => {}, 0],
    ['logged out', p => { p.document.cookie = ''; }, 1, true],
    ['another account', p => p.store.set('botc_tool_session', '2'), 1, true],
    ['a heart on another page', p => p.store.set('botc_fav_at', '2'), 1, true],
    ['the announcement closed', p => p.store.set('botc_announce_dismissed', 'Hi'), 1, true],
    ['the wiki edited', p => { p.live.version = 'v2'; }, 1],
    ['no connection', p => { p.live.version = null; }, 0]
  ]) {
    const p = await page();
    p.leave(); change(p); await p.back();
    assert.equal(p.reloads, reloads, what);
    assert.equal(p.style.visibility, hidden ? 'hidden' : undefined, what);
  }
  // A heart tapped on the list itself is already on it.
  const own = await page();
  own.store.set('botc_fav_at', '1'); own.leave(); await own.back();
  assert.equal(own.reloads, 0);
});

test('a first visit asks nothing; a stored file is checked; other pages are left alone', async () => {
  const p = await page();
  await p.back(false); assert.equal(p.live.heads, 0);
  p.nav.type = 'back_forward'; p.nav.transferSize = 0; p.live.version = 'v2';
  await p.back(false); assert.equal(p.reloads, 1);
  const other = await page({ version: '' });
  other.leave(); other.document.cookie = ''; await other.back();
  assert.equal(other.reloads, 0);
});
