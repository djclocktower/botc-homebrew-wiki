import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

/* BotcData.toolSession() (assets/data.js): whose browser space a page works
   in, what a guest made moving to the account that signs in, and a failed
   /api/me never being read as somebody else. */

const source = await readFile(new URL('../../assets/data.js', import.meta.url), 'utf8');

function store(init = {}) {
  const m = new Map(Object.entries(init).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)]));
  return { m, getItem: k => m.get(k) ?? null, setItem: (k, v) => { m.set(k, String(v)); }, removeItem: k => { m.delete(k); } };
}
const as = id => async () => ({ ok: true, status: 200, json: async () => (id ? { loggedIn: true, userId: id, username: 'u' + id } : { loggedIn: false }) });
const down = async () => { throw new TypeError('network'); };
const broken = async () => ({ ok: false, status: 500, json: async () => ({ error: 'Something went wrong' }) });

async function open(path, ls, me, { ss = store(), cookie = 'botc_li=1' } = {}) {
  const calls = [], on = {};
  const page = { me, reloads: 0, calls };
  const listen = (name, f) => { (on[name] = on[name] || []).push(f); };
  // Setting one cookie leaves the others, as in a browser.
  const jar = new Map(cookie ? [cookie.split('=')] : []);
  const document = { baseURI: 'https://botchomebrew.wiki/', hidden: false, addEventListener: listen,
    get cookie() { return [...jar].map(c => c.join('=')).join('; '); },
    set cookie(v) { const [k, x] = v.split(';')[0].split('='); if (/Max-Age=0/.test(v)) jar.delete(k); else jar.set(k, x); } };
  const context = vm.createContext({
    window: { addEventListener: listen }, URL, document, localStorage: ls, sessionStorage: ss,
    location: { pathname: path, protocol: 'https:', origin: 'https://botchomebrew.wiki', reload() { page.reloads++; } },
    fetch: async url => { calls.push(url); return url === '/api/me' ? page.me() : { ok: true, json: async () => ({}) }; }
  });
  vm.runInContext(source, context);
  page.document = document;
  page.session = await context.window.BotcData.toolSession();
  page.read = k => { const v = ls.getItem(page.session.key(k)); return v === null ? null : JSON.parse(v); };
  page.focus = async () => { on.visibilitychange.forEach(f => f()); await new Promise(r => setTimeout(r, 5)); };
  return page;
}

test('a guest\'s script and tokens move to the account on a reading page', async () => {
  const ls = store({
    botc_script: ['imp', 'monk'], botc_script_meta: { name: 'Mine', libId: 'g1' },
    botc_script_library: [{ id: 'g1', chars: ['imp', 'monk'], meta: { name: 'Mine', libId: 'g1' }, updated: 5 }],
    botc_token_set: ['a', 'b'], botc_token_style_v1: { adj: { global: { x: 1 } } }
  });
  const p = await open('/c/odyssey/warden', ls, as(7));
  assert.equal(p.session.key('botc_script'), 'botc_script:id:7');
  assert.deepEqual(p.read('botc_script'), ['imp', 'monk']);
  assert.equal(p.read('botc_script_meta').name, 'Mine');
  assert.deepEqual(p.read('botc_script_library').map(e => e.id), ['g1']);
  assert.deepEqual(p.read('botc_token_set'), ['a', 'b']);
  assert.ok(p.read('botc_token_style_v1'));
  assert.deepEqual([...ls.m.keys()].filter(k => !k.includes(':') && k !== 'botc_tool_last'), [], 'nothing is left in the guest space');
  assert.deepEqual(p.calls, ['/api/me'], 'and it costs no request of its own');
});

test('an account with work of its own gets the guest\'s beside it', async () => {
  const ls = store({
    'botc_script:id:7': ['poet'], 'botc_script_meta:id:7': { name: 'Theirs', libId: 'm1' },
    'botc_script_library:id:7': [
      { id: 'm1', chars: ['poet'], meta: { name: 'Theirs', libId: 'm1' }, updated: 1, saved: 9, syncedUpdated: 1 },
      { id: 'both', chars: ['x'], meta: { name: 'Same id' }, updated: 1 }],
    'botc_token_set:id:7': ['b', 'c'], 'botc_token_adj_v1:id:7': { global: { mine: 1 } },
    'botc_token_ovr_v1:id:7': { b: { name: 'Mine' } },
    botc_script: ['imp'], botc_script_meta: { name: 'Guest' },
    botc_script_library: [{ id: 'g1', chars: ['q'], meta: { name: 'Old' }, updated: 2 },
      { id: 'both', chars: ['y'], meta: { name: 'Same id' }, updated: 2, saved: 3, syncedUpdated: 2 }],
    botc_token_set: ['a', 'b'], botc_token_ext_v1: [{ slug: 'ext-a' }], botc_token_style_v1: { s: 1 },
    botc_token_adj_v1: { global: { guest: 1 } }, botc_token_ovr_v1: { a: { name: 'A' }, b: { name: 'Guest' } }
  });
  let p = await open('/scripts', ls, as(7));
  assert.deepEqual(p.read('botc_script'), ['poet'], 'the open script stays the account\'s');
  assert.equal(p.read('botc_script_meta').name, 'Theirs');
  const lib = p.read('botc_script_library');
  assert.deepEqual(lib.map(e => [e.meta.name, e.chars[0]]).sort(),
    [['Guest', 'imp'], ['Old', 'q'], ['Same id', 'x'], ['Same id', 'y'], ['Theirs', 'poet']]);
  assert.equal(new Set(lib.map(e => e.id)).size, 5, 'ids stay unique');
  assert.ok(lib.every(e => e.id === 'm1' || e.saved == null), 'a moved entry is not taken for one the account has');
  assert.equal(lib.find(e => e.id === 'm1').saved, 9);
  assert.deepEqual(p.read('botc_token_set'), ['b', 'c', 'a']);
  assert.deepEqual(p.read('botc_token_ext_v1'), [{ slug: 'ext-a' }]);
  assert.deepEqual(p.read('botc_token_style_v1'), { s: 1 }, 'the style is judged on its own key');
  assert.deepEqual(p.read('botc_token_adj_v1'), { global: { mine: 1 } });
  assert.deepEqual(p.read('botc_token_ovr_v1'), { a: { name: 'A' }, b: { name: 'Mine' } });
  p = await open('/script', ls, as(7));
  assert.equal(p.read('botc_script_library').length, 5, 'a second visit adds nothing');
});

test('a guest\'s open script updates the library entry it came from', async () => {
  const ls = store({
    'botc_script:id:7': ['poet'],
    botc_script: ['imp', 'monk'], botc_script_meta: { name: 'G', libId: 'g1' },
    botc_script_library: [{ id: 'g1', chars: ['imp'], meta: { name: 'G', libId: 'g1' }, updated: 5 }]
  });
  const p = await open('/script', ls, as(7));
  const lib = p.read('botc_script_library');
  assert.deepEqual(lib.map(e => [e.id, e.chars]), [['g1', ['imp', 'monk']]]);
});

test('a full storage loses nothing', async () => {
  const ls = store({ botc_script: ['imp'], botc_script_meta: { name: 'G' }, 'botc_script:id:7': ['poet'], botc_token_set: ['a'] });
  const set = ls.setItem;
  ls.setItem = () => { throw new Error('QuotaExceededError'); };
  const p = await open('/script', ls, as(7));
  assert.equal(p.session.owner, '7');
  assert.deepEqual(JSON.parse(ls.getItem('botc_script')), ['imp']);
  assert.deepEqual(JSON.parse(ls.getItem('botc_token_set')), ['a']);
  ls.setItem = set;
  const again = await open('/script', ls, as(7));
  assert.equal(again.read('botc_script_library')[0].meta.name, 'G');
});

test('a Fancy Scripts design is adopted, or kept with the recent ones', async () => {
  const guest = { app: 'fancyscripts', key: 'name:G', script: ['imp'], sourceLabel: 'G' };
  let ls = store({ botc_fancy_v2: guest });
  await open('/c/a/b', ls, as(7));
  assert.ok(ls.getItem('botc_fancy_v2'), 'a reading page does not carry megabytes about');
  let p = await open('/fancyscripts', ls, as(7));
  assert.equal(p.read('botc_fancy_v2').key, 'name:G');
  ls = store({ botc_fancy_v2: guest, 'botc_fancy_v2:id:7': { ...guest, key: 'name:M' }, 'botc_fancy_recent:id:7': [{ key: 'name:R', design: guest }] });
  p = await open('/fancyscripts', ls, as(7));
  assert.equal(p.read('botc_fancy_v2').key, 'name:M');
  assert.deepEqual(p.read('botc_fancy_recent').map(d => [d.key, d.name]), [['name:G', 'G'], ['name:R', undefined]]);
  assert.equal(ls.getItem('botc_fancy_v2'), null);
});

test('a guest\'s page keeps the plain keys and asks nothing', async () => {
  const ls = store({ botc_script: ['imp'] });
  const p = await open('/c/a/b', ls, down, { cookie: '' });
  assert.equal(p.session.key('botc_script'), 'botc_script');
  assert.deepEqual(p.calls, ['/api/boot']);
  assert.deepEqual([...ls.m.keys()], ['botc_script']);
});

test('a failed /api/me on refocus is not another account', async () => {
  const p = await open('/publish-script', store(), as(7));
  for (const me of [broken, down]) {
    p.me = me;
    await p.focus();
    assert.equal(p.reloads, 0);
    assert.match(p.document.cookie, /botc_li=1/, 'the login hint stays');
  }
  p.me = as(7);
  await p.focus();
  assert.equal(p.reloads, 0);
  p.me = as(8);
  await p.focus();
  assert.equal(p.reloads, 1, 'a real change still reloads');
});

test('work saved while /api/me was down comes back to its account', async () => {
  const ls = store({ 'botc_script:id:7': ['mine'] }), ss = store();
  await open('/script', ls, as(7));
  for (const me of [down, broken]) {
    const p = await open('/script', ls, me, { ss });
    assert.equal(p.session.offline, true);
    assert.equal(p.session.owner, '');
    ls.setItem(p.session.key('botc_script'), JSON.stringify(['built', me === down ? 'a' : 'b']));
    ls.setItem(p.session.key('botc_script_meta'), JSON.stringify({ name: 'Offline' }));
    ls.setItem(p.session.key('botc_token_set'), JSON.stringify(['t']));
  }
  // somebody else signs in first: it is not theirs
  let p = await open('/script', ls, as(8));
  assert.equal(p.read('botc_script'), null);
  assert.equal(p.read('botc_script_library'), null);
  p = await open('/script', ls, as(7));
  assert.deepEqual(p.read('botc_script'), ['mine']);
  assert.deepEqual(p.read('botc_script_library').map(e => e.chars), [['built', 'b']]);
  assert.deepEqual(p.read('botc_token_set'), ['t']);
  assert.deepEqual([...ls.m.keys()].filter(k => /offline/.test(k)), []);
});

test('offline work of an unknown account goes to whoever is found next', async () => {
  const ls = store();
  const off = await open('/tokens', ls, down);
  ls.setItem(off.session.key('botc_token_set'), '["t"]');
  const p = await open('/tokens', ls, as(9));
  assert.deepEqual(p.read('botc_token_set'), ['t']);
});
