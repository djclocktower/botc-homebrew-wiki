/* The Back button showing a reading page from memory: which responses allow
   it, and what must never come back with it (assets/data.js, "botc_gen"). */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { fixture } from './worker-fixture.mjs';

const member = id => ({ headers: { Cookie: 'botc_session=user-' + id + '; botc_li=1', 'Sec-CH-UA': '"Chromium";v="150"' } });
const SHARED = 'private, no-cache';
async function site(t) {
  const f = await fixture(); t.after(() => f.finish());
  for (const id of [1, 2]) {
    f.db.prepare("INSERT INTO users(id,username,password_hash) VALUES(?,?,'')").run(id, 'user-' + id);
    f.state.sessions.set('sess:user-' + id, { userId: id, username: 'user-' + id });
  }
  f.insert('characters', 'open', { slug: 'open', name: 'Open', team: 'demon', ability: 'x', art: 'art/open.png' });
  f.insert('characters', 'hidden', { slug: 'hidden', name: 'Hidden', team: 'demon', ability: 'x' }, 'draft');
  f.db.exec("UPDATE characters SET owner_id=1");
  return f;
}
const cc = res => res.headers.get('Cache-Control');

test('published shared pages may be restored by Back, on a miss and on a hit', async t => {
  const f = await site(t);
  f.insert('scripts', 'demo', { slug: 'demo', name: 'Demo', characters: ['open'] });
  for (const path of ['/c/test-set/open', '/s/demo', '/all-characters', '/team?t=demon']) {
    for (let i = 0; i < 2; i++) {
      const res = await f.safeRequest(path, member(1)); await f.settle();
      assert.equal(res.status, 200);
      assert.equal(cc(res), SHARED, path);
      // Without this the browser's own stored copy is reused on Back,
      // however old it is, with no question asked.
      assert.equal(res.headers.get('Vary'), '*', path);
      // Safari and Firefox send no Sec-CH-UA, and get what they always did.
      const other = await f.safeRequest(path, { headers: { Cookie: 'botc_session=user-1' } });
      assert.equal(cc(other), 'no-store', path);
      assert.equal(other.headers.get('Vary'), null, path);
    }
  }
});

// What a restored page compares with a HEAD of its own address.
test('a page names its version, the same for a HEAD, and any edit moves it', async t => {
  const f = await site(t);
  const mark = async (path, opts) => /page;desc="([^"]+)"/.exec((await f.safeRequest(path, opts)).headers.get('Server-Timing') || '')?.[1];
  for (const path of ['/c/test-set/open', '/all-characters']) {
    const was = await mark(path, member(1)); await f.settle();
    assert.ok(was, path);
    assert.equal(await mark(path, member(2)), was);
    assert.equal(await mark(path, { ...member(1), method: 'HEAD' }), was);
    await f.hooks.bumpContentVersion(f.env, 'character');
    assert.notEqual(await mark(path, { ...member(1), method: 'HEAD' }), was, path);
  }
  assert.equal(await mark('/c/test-set/hidden', member(1)), undefined);
});

test('drafts, private-parent pages, missing and degraded pages stay no-store', async t => {
  const f = await site(t);
  assert.equal(cc(await f.safeRequest('/c/test-set/hidden', member(1))), 'no-store');
  assert.equal(cc(await f.safeRequest('/c/test-set/nothing', { headers: { Accept: 'text/html' } })), 'no-store');
  // A published page whose script is a draft: served to its owner only.
  f.insert('scripts', 'private', { slug: 'private', name: 'P', characters: [] }, 'draft');
  f.db.exec("UPDATE scripts SET owner_id=1");
  await f.hooks.ensurePagesTable(f.env);
  f.db.exec("INSERT INTO pages(slug,title,parent_type,parent_slug,owner_id,data,status) VALUES('lore','LORE','script','private',1,'{}','published')");
  const lore = await f.safeRequest('/p/lore', member(1));
  assert.equal(lore.status, 200);
  assert.equal(cc(lore), 'no-store');
  // A page rendered while a shared registry could not be read.
  const build = async () => new Response('x', { headers: { 'Content-Type': 'text/html', 'X-Botc-View': 'character|open', 'X-Botc-Degraded': '1' } });
  const url = new URL('https://botchomebrew.wiki/c/test-set/open');
  assert.equal(cc(await f.hooks.ssrRoute(f.env, f.ctx, new Request(url), url, build)), 'no-store');
  for (const path of ['/api/me', '/api/page-viewer?type=character&slug=open'])
    assert.equal(cc(await f.safeRequest(path, member(1))), 'no-store', path);
});

test('a write or a change of session moves botc_gen; reading and favorites do not', async t => {
  const f = await site(t);
  const gen = async (path, opts) => (await f.safeRequest(path, opts)).headers.getSetCookie().filter(c => c.startsWith('botc_gen='));
  f.env.SESSIONS.delete = async k => { f.state.sessions.delete(k); };
  const post = (id, body) => ({ method: 'POST', body: JSON.stringify(body || {}), headers: { 'Content-Type': 'application/json', ...(id ? member(id).headers : {}) } });
  const a = await gen('/api/publish', post(1, { type: 'character', slug: 'open', status: 'draft' }));
  const b = await gen('/api/comments', post(1, {}));
  assert.equal(a.length, 1); assert.equal(b.length, 1);
  assert.notEqual(a[0].split(';')[0], b[0].split(';')[0]);
  assert.doesNotMatch(a[0], /HttpOnly/);
  assert.equal((await gen('/api/favorite', post(1, { type: 'character', slug: 'open', on: true }))).length, 0);
  assert.equal((await gen('/c/test-set/open', member(1))).length, 0);
  assert.equal((await gen('/api/view', post(0, { type: 'character', slug: 'open' }))).length, 0);
  assert.equal((await gen('/api/logout', post(1))).length, 1);
});

/* data.js in a page of its own: what a restore does. */
async function page(path, cookie) {
  const src = await readFile(new URL('../../assets/data.js', import.meta.url), 'utf8');
  const on = {}, sent = [], store = new Map();
  let now = 1e12, reloads = 0;
  const document = { cookie, addEventListener() {}, dispatchEvent() {}, body: {}, baseURI: 'https://x/', querySelector: () => null,
    documentElement: { style: {}, setAttribute() {}, removeAttribute() {}, hasAttribute: () => false } };
  const storage = { getItem: k => store.has(k) ? store.get(k) : null, setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k) };
  class D extends Date { static now() { return now; } }
  const nav = { type: 'navigate', transferSize: 5000, decodedBodySize: 9000, serverTiming: [{ name: 'page', description: 'v1' }] };
  const live = { version: 'v1', heads: 0 };
  const window = { addEventListener: (ev, fn) => (on[ev] ||= []).push(fn), document };
  const ctx = { window, document, localStorage: storage, sessionStorage: storage, Date: D, URL, Promise, Map, CustomEvent: class {}, history: {},
    performance: { getEntriesByType: () => [nav] }, setTimeout, fetch: async (url, o) => {
      if (!o || o.method !== 'HEAD' || live.version === null) throw new Error('no network');
      live.heads++; return { headers: { get: () => 'page;desc="' + live.version + '", d1;desc="0 queries"' } };
    },
    location: { pathname: path, href: 'https://x' + path, protocol: 'https:', reload() { reloads++; } },
    BroadcastChannel: class { constructor(n) { this.n = n; } postMessage() { sent.push(this.n); } close() {} } };
  vm.runInNewContext(src, ctx);
  const fire = (ev, e = {}) => { let stopped = false; e.stopImmediatePropagation = () => { stopped = true; };
    for (const fn of on[ev] || []) { fn(e); if (stopped) break; } return stopped; };
  return { document, nav, sent, live, data: window.BotcData, settle: () => new Promise(r => setTimeout(r, 5)), wait: ms => { now += ms; }, get reloads() { return reloads; },
    leave: () => fire('pagehide'), back: (persisted = true) => fire('pageshow', { persisted }) };
}
const IN = 'botc_li=1; botc_gen=a';

test('Back reloads a reading page after a save, a logout, a switch or a long time, and hides it first', async () => {
  for (const [what, change, reload] of [
    ['nothing', () => {}, 0],
    ['a save', p => { p.document.cookie = 'botc_li=1; botc_gen=b'; }, 1],
    ['a logout', p => { p.document.cookie = 'botc_gen=b'; }, 1],
    ['another account', p => { p.document.cookie = 'botc_gen=c; botc_li=1'; }, 1],
    ['cookies wiped', p => { p.document.cookie = ''; }, 1],
    ['nine minutes', p => p.wait(9 * 60e3), 0],
    ['six hours', p => p.wait(6 * 3600e3), 1]
  ]) {
    const p = await page('/c/set/name', IN);
    p.leave(); change(p);
    assert.equal(p.back(), !!reload, what);
    assert.equal(p.reloads, reload, what);
    assert.equal(p.document.documentElement.style.visibility, reload ? 'hidden' : undefined, what);
  }
});

test('a restored page asks for its version, and loads again only when somebody has changed it', async () => {
  for (const [what, set, reload] of [
    ['unchanged', () => {}, 0],
    ['edited by somebody else', p => { p.live.version = 'v2'; }, 1],
    ['taken down', p => { p.live.version = ''; }, 1],
    ['no connection', p => { p.live.version = null; }, 0],
    ['a comment half written', p => { p.live.version = 'v2'; p.document.activeElement = { tagName: 'TEXTAREA', value: 'I think' }; }, 0]
  ]) {
    const p = await page('/c/set/name', IN);
    p.leave(); set(p); p.back(); await p.settle();
    assert.equal(p.reloads, reload, what);
  }
  const guest = await page('/c/set/name', '');
  guest.leave(); guest.back(); await guest.settle();
  assert.equal(guest.live.heads, 0, 'signed out it costs no request');
});

test('a page with private controls never comes back from memory', async () => {
  const p = await page('/c/set/name', IN);
  p.data.ownControls(); p.leave(); p.back();
  assert.equal(p.reloads, 1);
  // And every page a signed-in reader opens tells such pages to go.
  assert.ok((await page('/tools', 'botc_li=1')).sent.includes('botc_own'));
});

test('a copy out of the browser\'s own store is loaded again; a first visit never is', async () => {
  const p = await page('/all-characters', IN);
  p.back(false); assert.equal(p.reloads, 0);
  p.nav.transferSize = 0; p.back(false); assert.equal(p.reloads, 0);
  p.nav.type = 'back_forward'; p.back(false); assert.equal(p.reloads, 1);
});

test('editors and tools are never reloaded by this, and opening or leaving a page that saves counts as a save', async () => {
  for (const [path, writer] of [['/edit', 1], ['/create', 1], ['/publish-news', 1], ['/dashboard', 1], ['/account', 1], ['/login', 1], ['/script', 0], ['/tokens', 0]]) {
    const p = await page(path, IN);
    // Told as it opens, before a save or a logout can happen there.
    assert.equal(/botc_gen=(?!a)/.test(p.document.cookie), !!writer, path);
    if (writer) assert.ok(p.sent.includes('botc_gen'), path);
    const opened = p.document.cookie;
    p.leave();
    assert.equal(p.document.cookie !== opened, !!writer, path);
    p.document.cookie = ''; p.back();
    assert.equal(p.reloads, 0, path);
  }
});

test('the first page after a change tells the remembered ones', async () => {
  assert.deepEqual((await page('/', 'botc_gen=z')).sent, ['botc_gen']);
});
