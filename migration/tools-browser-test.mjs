/* The Script Builder, Token Tool, Icon Forge and the Grimoire's script
   loading in a real browser: the bugs
   that have been fixed once, so they stay fixed. Made-up characters, a stand-in
   for every /api/ call, nothing sent anywhere. About half a minute.

     node migration/tools-browser-test.mjs            needs Playwright and Chromium
     TOOLS_TEST_PORT=8859 ONLY=undo node ...          another port, some of the tests

   Playwright is not a dependency of the wiki: a global install is found
   through NODE_PATH (NODE_PATH=$(npm root -g)). */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.TOOLS_TEST_PORT) || 8859;
const B = 'http://localhost:' + PORT;
let chromium;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch {
  console.error('NOT RUN: Playwright is not installed (try NODE_PATH=$(npm root -g)).');
  process.exit(2);
}

/* ── the wiki, made up ── */
const TEAMS = ['townsfolk', 'townsfolk', 'townsfolk', 'townsfolk', 'outsider', 'outsider', 'minion', 'minion', 'demon', 'traveller'];
const char = (slug, name, o = {}) => ({
  slug, page: 'set/' + slug, name, team: 'townsfolk', ability: 'Each night, learn about ' + slug + '.', creator: 'Maker',
  tags: 'Death', appearsIn: 'A Set', art: 'art/' + slug + '.png', classification: 'standard', v: slug, firstNight: 0, otherNight: 0,
  firstNightReminder: '', otherNightReminder: '', reminders: [], jinxes: [], ...o
});
const CHARS = Array.from({ length: 60 }, (_, i) => char('char-' + i, 'Char ' + i, {
  team: TEAMS[i % 10], creator: 'Maker ' + (i % 7), firstNight: i + 1, otherNight: i + 2, reminders: ['TOK' + i]
})).concat([
  char('constructor', 'Constructor', { ability: 'Each day, build.' }),
  char('accountant-a', 'Accountant', { creator: 'Ann' }), char('accountant-b', 'Accountant', { creator: 'Bob' }),
  char('impresario', 'Impresario', { team: 'demon' }),
  char('taiyi', '太一', { ability: 'You start knowing one thing.' }), char('shouwei', '守卫', { ability: 'You start knowing two things.' })
]);
const GRID = ['slug', 'page', 'name', 'team', 'ability', 'creator', 'tags', 'appearsIn', 'art', 'classification', 'v'];
const grid = CHARS.map(c => Object.fromEntries(GRID.map(k => [k, c[k]])));
const SCRIPTS = Array.from({ length: 70 }, (_, i) => ({ slug: 'script-' + i, name: 'Script ' + i, author: 'Writer ' + i, characters: ['char-' + i % 60, 'off-imp'] }))
  .concat([{ slug: 'moonfall', name: 'Moonfall', author: 'Ann', characters: ['char-1', 'char-2', 'off-imp'] }]);
const COLLECTIONS = [{ id: 'a-set', slug: 'a-set', displayName: 'A Set', author: 'Ann', match: [], include: ['char-3', 'char-4'], exclude: [] }];
const PAGE_JSON = [{ id: '_meta', name: 'Moonfall', author: 'Ann' }, ...[1, 2].map(i => ({ id: 'char' + i, name: 'Char ' + i, team: CHARS[i].team, ability: CHARS[i].ability })), 'imp'];

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webp': 'image/webp', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.wasm': 'application/wasm' };
const server = http.createServer((q, s) => {
  const u = new URL(q.url, B);
  const send = (c, t, b) => { s.writeHead(c, { 'content-type': t, 'cache-control': 'no-store' }); s.end(b); };
  const json = x => send(200, TYPES['.json'], JSON.stringify(x));
  if (u.pathname === '/characters.json') return json(u.searchParams.get('fields') === 'grid' ? grid : CHARS);
  if (u.pathname === '/scripts.json') return json(SCRIPTS);
  if (u.pathname === '/collections.json') return json(COLLECTIONS);
  if (u.pathname === '/api/page-json') return json(PAGE_JSON);
  if (u.pathname.startsWith('/api/')) return json({});
  let p = decodeURIComponent(u.pathname);
  if (p === '/') p = '/index';
  if (!path.extname(p)) p += '.html';
  const f = path.normalize(ROOT + p);
  if (!f.startsWith(ROOT + path.sep) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) return send(404, 'text/plain', '');
  send(200, TYPES[path.extname(f)] || 'application/octet-stream', fs.readFileSync(f));
});

/* ── helpers ── */
const wait = ms => new Promise(r => setTimeout(r, ms));
let bad = 0;
/* The account's My Scripts, as /api/my-scripts keeps it: a `base` that is
   not the stored stamp is somebody else's save. */
const account = list => ({ n: 100, s: Object.fromEntries((list || []).map(e => [e.id, e])), log: [] });
function myScripts(a, b) {
  const saved = {}, lost = [], kept = [];
  a.log.push(b);
  for (const r of b.remove || []) {
    const id = r.id || r, h = a.s[id];
    if (h && r.base && r.base !== h.saved) kept.push(h); else delete a.s[id];
  }
  for (const e of b.put || []) {
    const h = a.s[e.id];
    if (h && h.saved !== e.base) { lost.push(e.id); continue; }
    a.s[e.id] = { id: e.id, chars: e.chars, meta: e.meta, updated: e.updated, saved: ++a.n };
    saved[e.id] = a.n;
  }
  return { ok: true, saved, lost, conflicts: lost.length, max: 50, ...(kept.length ? { kept: true, script: kept[0] } : {}) };
}
let browser;
async function context(o = {}) {
  const c = await browser.newContext({ viewport: o.phone ? { width: 390, height: 839 } : { width: 1280, height: 860 }, hasTouch: !!o.phone, isMobile: !!o.phone, acceptDownloads: true, serviceWorkers: 'block' });
  if (o.user) await c.addCookies([{ name: 'botc_li', value: '1', url: B }]);
  await c.route('**/*', async r => {
    const u = new URL(r.request().url());
    const json = x => r.fulfill({ contentType: 'application/json', body: JSON.stringify(x) });
    if (u.origin !== B) return r.abort();
    if (o.hook && await o.hook(r, u, json)) return;
    if (u.pathname === '/api/me') return json(o.user ? { loggedIn: true, userId: o.user, username: 'tester' } : { loggedIn: false });
    if (u.pathname === '/api/my-scripts') {
      if (!o.acct) return json({ owner: o.user || 0, scripts: [] });
      return json(r.request().method() === 'GET' ? { owner: o.user, scripts: Object.values(o.acct.s) } : myScripts(o.acct, JSON.parse(r.request().postData() || '{}')));
    }
    return r.continue();
  });
  return c;
}
async function open(c, u = '/script') {
  const p = await c.newPage();
  p.errs = []; p.asked = [];
  p.on('pageerror', e => p.errs.push(e.message));
  p.on('dialog', d => { p.asked.push(d.message()); d.accept(); });
  await p.goto(B + u);
  return p;
}
const ready = p => p.waitForFunction(() => window.ScriptBuilder && window.ScriptBuilder.ready(), null, { timeout: 20000 });
const order = p => p.evaluate(() => window.ScriptBuilder.order());
const nameNow = p => p.evaluate(() => window.ScriptBuilder.meta().name || '');
const key = (k, user) => k + (user ? ':id:' + user : '');
/* What is in this browser before the builder opens: {open: id, lib: [...]} */
async function seed(c, lib, openId, user) {
  const p = await c.newPage();
  await p.goto(B + '/assets/tools.css');
  await p.evaluate(([lib, openId, K]) => {
    const e = lib.find(x => x.id === openId);
    localStorage.setItem(K[0], JSON.stringify(e ? e.chars : []));
    localStorage.setItem(K[1], JSON.stringify(e ? { ...e.meta, libId: e.id } : {}));
    localStorage.setItem(K[2], JSON.stringify(lib));
  }, [lib, openId, ['botc_script', 'botc_script_meta', 'botc_script_library'].map(k => key(k, user))]);
  await p.close();
}
const entry = (id, chars, name, more = {}) => ({ id, chars, meta: { name, author: 'me', libId: id }, updated: Date.now() - 1e6, ...more });
const library = async (p, user) => (await p.evaluate(k => JSON.parse(localStorage.getItem(k) || '[]'), key('botc_script_library', user)))
  .map(e => ({ id: e.id, name: e.meta.name, chars: e.chars.join() }));
const accountNow = a => Object.values(a.s).map(e => ({ id: e.id, name: e.meta.name, chars: e.chars.join() }));
const named = (list, n) => (list.find(e => e.name === n) || {}).chars;
const openEntry = async (p, id) => {
  await p.click('#sbx-seg-lib');
  await p.evaluate(i => document.querySelector('#sbx-lib-list [data-id="' + i + '"] [data-act=open]').click(), id);
};
const toast = p => p.evaluate(() => [...document.querySelectorAll('.sbx-toast')].map(e => e.textContent).join('|'));
const fileJSON = arr => ({ name: 'i.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(arr)) });

const grimReady = async p => { await p.waitForSelector('#gm-app:not([hidden])', { timeout: 20000 }); await wait(400); };
const grimScript = p => p.evaluate(() => JSON.parse(localStorage.getItem('botc_grimoire')).script);
const grimSheet = p => p.evaluate(() => {   // the character sheet, in full
  const tab = () => document.querySelector('[data-act=sheet][data-id=chars]').click();
  tab();
  if (!document.querySelector('#gm-paper').textContent) tab();
  document.querySelector('[data-act=growsheet]')?.click();
  return document.getElementById('gm-paper').textContent;
});

/* ── the tests: each has a browser context to itself ── */
const T = {
  async 'undo: import, share and Random keep the script they replace'(check) {
    for (const how of ['import', 'share', 'random']) {
      const c = await context();
      await seed(c, [entry('old1', ['char-1', 'char-2', 'char-3'], 'OLD')], 'old1');
      const p = await open(c, how === 'share'
        ? '/script?share=' + Buffer.from(JSON.stringify({ c: ['char-20', 'char-21'], n: 'NEW', a: 'z', m: {} })).toString('base64url') : '/script');
      await ready(p);
      await wait(400);
      if (how === 'import') {
        await p.setInputFiles('#sb-import-file', fileJSON([{ id: '_meta', name: 'NEW' }, ...[10, 11].map(i => ({ id: 'char' + i, name: 'Char ' + i, team: CHARS[i].team, ability: CHARS[i].ability }))]));
        await p.locator('dialog[open] [data-v=ok]').click();
      } else if (how === 'random') {
        await p.click('#sb-randomize');
        const go = p.locator('dialog[open] [data-v=ok]');
        await wait(300);
        if (await go.count()) await go.click();
      }
      await wait(900);
      const now = (await order(p)).join();
      check(how + ': another script is open', now !== 'char-1,char-2,char-3' && now, now);
      await p.evaluate(() => window.ScriptBuilder.undo());
      await wait(900);
      const lib = await library(p);
      check(how + ', undone: the old script is back', (await order(p)).join() === 'char-1,char-2,char-3', await order(p));
      check(how + ', undone: its saved copy is its own', lib.find(e => e.id === 'old1').chars === 'char-1,char-2,char-3' && lib.filter(e => e.name === 'OLD').length === 1, lib);
      check(how + ', undone: the new one is still saved', lib.some(e => e.id !== 'old1' && e.chars === now), lib);
      check(how + ': no errors', !p.errs.length, p.errs);
      await c.close();
    }
  },

  async 'a script deleted on another device stays deleted'(check) {
    const e = entry('x', ['char-1', 'char-2'], 'X', { saved: 5 });
    const acct = account([e]);
    const c = await context({ user: 7, acct });
    let p = await open(c);
    await ready(p);
    await openEntry(p, 'x');
    await wait(2500);
    await p.close();
    delete acct.s.x;
    p = await open(c);
    await ready(p);
    await wait(3500);
    check('opening the builder does not save it again', !acct.s.x && !accountNow(acct).length, accountNow(acct));
    check('what is open is still open', (await order(p)).join() === 'char-1,char-2', await order(p));
    await p.evaluate(() => document.querySelector('#sb-script .sbx-ch-x').click());
    await wait(3500);
    check('a change saves it as a new script', accountNow(acct).length === 1 && !acct.s.x, accountNow(acct));
    await c.close();
  },

  async 'a tab left open does not overwrite newer work'(check) {
    for (const how of ['left', 'edited']) {
      const now = Date.now();
      const acct = account([entry('x', ['char-1', 'char-2'], 'X', { saved: 1 }), entry('y', ['char-5'], 'Y', { saved: 1 })]);
      const c = await context({ user: 7, acct });
      const p = await open(c);
      await ready(p);
      await openEntry(p, 'x');
      await wait(2200);
      const q = await open(c);   // a second tab, on another script
      await ready(q);
      await openEntry(q, 'y');
      await wait(500);
      acct.s.x = { ...entry('x', ['char-1', 'char-2', 'char-30', 'char-31'], 'X phone'), updated: now, saved: ++acct.n };
      await q.reload();
      await ready(q);
      await wait(2500);
      if (how === 'edited') {
        // both in one go: the other copy lands while this one is being changed
        await p.evaluate(() => {
          const k = 'botc_script_library:id:7', lib = JSON.parse(localStorage.getItem(k)), e = lib.find(x => x.id === 'x');
          e.chars = e.chars.concat('char-40');
          e.meta.name = 'X laptop';
          e.updated = Date.now();
          localStorage.setItem(k, JSON.stringify(lib));
          document.querySelector('#sb-script .sbx-ch-x').click();
        });
      }
      else await p.goto(B + '/tools');
      await wait(3500);
      const a = accountNow(acct);
      if (how === 'left') check('left: the newer copy stands, and nothing else is made', named(a, 'X phone') === 'char-1,char-2,char-30,char-31' && a.length === 2, a);
      else {
        check('edited: the other copy stands', named(a, 'X laptop') === 'char-1,char-2,char-30,char-31,char-40', a);
        check('edited: this one is kept beside it', named(a, 'X phone (copy)') === 'char-2,char-30,char-31', a);
      }
      await c.close();
    }
  },

  async 'a delete the account refuses brings the script back'(check) {
    const acct = account([entry('x', ['char-1'], 'X', { saved: 1 })]);
    const c = await context({ user: 7, acct });
    const p = await open(c);
    await ready(p);
    await wait(1500);
    acct.s.x = { ...acct.s.x, chars: ['char-1', 'char-9'], updated: Date.now(), saved: 50 };
    await p.click('#sbx-seg-lib');
    await p.evaluate(() => document.querySelector('#sbx-lib-list [data-id="x"] [data-act=del]').click());
    await wait(3500);
    const sent = acct.log.flatMap(b => b.remove || [])[0];
    check('the delete says which version it saw', sent && sent.id === 'x' && sent.base === 1, sent);
    check('the newer one is kept and listed', acct.s.x && (await library(p, 7)).some(e => e.id === 'x' && e.chars === 'char-1,char-9'), await library(p, 7));
    await c.close();
  },

  async 'an upload goes to the script it was for'(check) {
    let go;
    const gate = new Promise(r => { go = r; });
    const acct = account([entry('x', ['char-1'], 'X', { saved: 1 }), entry('y', ['char-5'], 'Y', { saved: 1 })]);
    const c = await context({ user: 7, acct, hook: async (r, u, json) => { if (u.pathname !== '/api/my-scripts/image') return false; await gate; await json({ path: 'scripts/xlogo.png' }); return true; } });
    const p = await open(c);
    await ready(p);
    await openEntry(p, 'x');
    await wait(500);
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
    await p.setInputFiles('#sb-logo-file', { name: 'l.png', mimeType: 'image/png', buffer: png });
    await wait(400);
    await openEntry(p, 'y');
    await wait(500);
    go();
    await wait(900);
    const logos = await p.evaluate(() => JSON.parse(localStorage.getItem('botc_script_library:id:7')).map(e => [e.id, e.meta.exportLogo || '']));
    check('on X and not on Y', /xlogo/.test(logos.find(l => l[0] === 'x')[1]) && !logos.find(l => l[0] === 'y')[1], logos);
    await c.close();
  },

  async 'export after a page drawn from the last visit'(check) {
    let card = false, slow = false;
    const c = await context({ hook: async (r, u) => {
      if (u.pathname !== '/characters.json') return false;
      if (u.searchParams.get('fields') !== 'grid' && !card) { await r.abort(); return true; }
      if (slow) await wait(1200);
      return false;
    } });
    await seed(c, [entry('a', ['char-1', 'char-3'], 'A')], 'a');
    let p = await open(c);
    await wait(2000);
    await p.close();
    card = slow = true;
    p = await open(c);
    await ready(p);
    await wait(1800);
    const [d] = await Promise.all([p.waitForEvent('download'), p.evaluate(() => document.getElementById('sb-export').click())]);
    const out = JSON.parse(fs.readFileSync(await d.path(), 'utf8')).filter(x => x.id !== '_meta' && /^Char /.test(x.name));
    check('night order and reminders are in the file', out.length === 2 && out[0].firstNight > 0 && out[0].reminders.join() === 'TOK1', out);
    await c.close();
  },

  async 'the panel search'(check) {
    const c = await context();
    const p = await open(c);
    await ready(p);
    await p.waitForFunction(() => document.querySelectorAll('#sb-add-list .sbx-off').length > 0);
    await p.focus('#sb-filter');
    await p.keyboard.type('imp');
    await p.keyboard.press('Enter');
    await wait(300);
    check('Enter on "imp" adds the Imp', (await order(p)).join() === 'off-imp', await order(p));
    await p.fill('#sb-filter', 'constructor');
    await p.keyboard.press('Enter');
    await wait(300);
    check('a character called Constructor is a character', (await order(p)).includes('constructor') && (await p.textContent('#sb-script')).includes('Each day, build.'), await order(p));
    await p.fill('#sb-filter', 'accountant');
    await wait(400);
    const by = await p.$$eval('#sb-add-list .sbx-add-by', x => x.filter(e => e.offsetParent).map(e => e.textContent));
    check('same name: the creator is shown', by.includes('by Ann') && by.includes('by Bob'), by);
    check('one name: it is not', !(await p.evaluate(async () => {
      const f = document.getElementById('sb-filter'); f.value = 'char 7'; f.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise(r => setTimeout(r, 400));
      return [...document.querySelectorAll('#sb-add-list .sbx-add-by')].filter(e => e.offsetParent).length;
    })));
    check('no "Open the panel" beside an open panel', !(await p.evaluate(() => { window.ScriptBuilder.undo(); window.ScriptBuilder.undo(); return [...document.querySelectorAll('.sbx-empty-panel')].some(e => e.offsetParent); })));
    check('no errors', !p.errs.length, p.errs);
    await c.close();
  },

  async 'import'(check) {
    const c = await context();
    const p = await open(c);
    await ready(p);
    await p.click('[data-empty=wiki]');
    check('"Start from a wiki script" is on the Import tab, in the search box', await p.evaluate(() => document.activeElement.classList.contains('tsh-q') && document.querySelector('.sbx-tab.on').textContent) === 'Import');
    await p.keyboard.type('moonf');
    await p.waitForFunction(() => document.querySelectorAll('.tsh-row').length === 1);
    await p.click('.tsh-row');
    await p.waitForFunction(() => window.ScriptBuilder.order().length === 3);
    check('a wiki script into an empty builder asks nothing', !(await p.$('dialog[open]')) && !p.asked.length, p.asked);
    check('and lands on the Script tab', (await p.textContent('.sbx-tab.on')).trim() === 'Script' && await nameNow(p) === 'Moonfall');
    await p.evaluate(() => document.querySelector('[data-tab=import].sbx-tab').click());
    await p.fill('#sb-paste', JSON.stringify([{ id: '太一', name: '太一', team: 'townsfolk', ability: 'You start knowing one thing.' }, { id: '守卫', name: '守卫', team: 'townsfolk', ability: 'You start knowing two things.' }]));
    await p.click('#sb-paste-go');
    await p.locator('dialog[open] [data-v=ok]').click();
    await wait(500);
    check('names with no Latin letters find their pages', (await order(p)).join() === 'taiyi,shouwei', await order(p));
    await c.close();
  },

  async 'share: the id style is the one the Worker keeps'(check) {
    const c = await context();
    const share = m => '/script?share=' + Buffer.from(JSON.stringify({ c: ['char-1'], n: 'S', m })).toString('base64url');
    const ids = async m => { const p = await open(c, share(m)); await ready(p); await wait(400); const r = await p.evaluate(() => window.ScriptBuilder.meta().exportIds || null); await p.close(); return r; };
    const a = await ids({ exportIds: { mode: 'full', prefix: 'My Pre' } }), b = await ids({ exportIds: { mode: 'constructor' } }), d = await ids({ exportIds: { mode: 'short' } });
    check('a known style is kept, its prefix cleaned', a && a.mode === 'full' && /^[a-z0-9_]+$/i.test(a.prefix), a);
    check('an unknown one and the default are not', !b && !d, [b, d]);
    await c.close();
  },

  async 'Analyse reads official tags'(check) {
    const c = await context();
    await seed(c, [entry('a', ['off-washerwoman', 'off-empath', 'off-chef', 'off-imp'], 'A')], 'a');
    const p = await open(c);
    await ready(p);
    await wait(500);
    await p.click('.sbx-tab[data-tab=analyse]');
    await wait(500);
    const t = await p.textContent('#sbx-analyse-body');
    check('they learn things', !/Nobody learns|0 learn/i.test(t) && /Information/i.test(t), t.slice(0, 300));
    await c.close();
  },

  async 'the keyboard'(check) {
    const c = await context();
    await seed(c, [entry('a', ['char-0', 'char-1', 'char-2', 'char-3'], '')], 'a');
    const p = await open(c);
    await ready(p);
    await wait(500);
    for (const [box, what] of [['#sb-name', 'the name'], ['#sb-filter', 'the panel search']]) {
      await p.focus(box);
      await p.keyboard.type('Hello', { delay: 25 });
      await wait(500);
      await p.keyboard.press('Control+z');
      check('Ctrl+Z in ' + what + ' undoes the word, not a letter', await p.inputValue(box) === '', await p.inputValue(box));
      await p.fill(box, '');
      await wait(600);   // what that redraws is not this box's typing
    }
    await wait(300);
    await p.click('#sbx-arrange');
    const at = () => p.evaluate(() => { const a = document.activeElement, r = a.closest('.sbx-ch'); return (r ? r.dataset.slug : a.tagName) + ' ' + (a.dataset.move || a.className); });
    await p.focus('#sb-script .sbx-ch:nth-child(1) [data-move=down]');
    await p.keyboard.press('Enter');
    await wait(150);
    check('a moved row keeps the focus', await at() === 'char-0 down' && (await order(p)).slice(0, 2).join() === 'char-1,char-0', await at());
    await p.focus('#sb-script .sbx-ch:nth-child(1) .sbx-ch-x');
    await p.keyboard.press('Enter');
    await wait(150);
    check('after a remove it is on the next row', await at() === 'char-0 sbx-ch-x', await at());
    await p.focus('.sbx-tab[data-tab=script]');
    await p.keyboard.press('ArrowRight');
    const tab = () => p.evaluate(() => { const a = document.activeElement, q = document.getElementById(a.getAttribute('aria-controls') || 'none'); return [a.dataset.tab, a.getAttribute('aria-selected'), a.tabIndex, !!q && q.getAttribute('role') === 'tabpanel' && q.offsetHeight > 0].join(); });
    check('arrow keys move between the tabs', await tab() === 'night,true,0,true', await tab());
    await p.keyboard.press('End');
    check('End is the last tab, not Fancy Scripts', (await tab()).startsWith('meta,true'), await tab());
    await p.evaluate(() => { document.activeElement.blur(); document.getElementById('sb-new-char').click(); });
    await p.evaluate(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: '2', bubbles: true })));
    check('number keys leave a page behind a dialog alone', await p.evaluate(() => document.querySelector('.sbx-tab.on').dataset.tab) === 'meta');
    check('no errors', !p.errs.length, p.errs);
    await c.close();
  },

  async 'on a phone'(check) {
    const c = await context({ phone: true });
    await seed(c, [entry('a', CHARS.slice(0, 13).map(x => x.slug), 'A Script With A Name')], 'a');
    const p = await open(c);
    await ready(p);
    await wait(600);
    const m = await p.evaluate(() => {
      const box = s => document.querySelector(s).getBoundingClientRect(), x = box('#sb-script .sbx-ch-x'), b = box('#sb-script .sbx-ch-b');
      return {
        head: box('.sbx-tabs').bottom, wide: document.documentElement.scrollWidth,
        words: [...document.querySelectorAll('.sbx-acts > * .sbx-b-txt, .sbx-acts .sbx-b-txt')].filter(e => e.offsetParent).map(e => e.textContent),
        chips: [...document.querySelectorAll('.sbx-cnt')].every(e => { const r = e.getBoundingClientRect(); return r.right <= innerWidth && r.left >= 0; }),
        target: Math.min(x.width, x.height, b.width, b.height), gap: b.top - x.bottom
      };
    });
    check('the header is under 240px', m.head <= 240, m);
    check('nothing is wider than the screen', m.wide <= 390, m);
    check('the buttons have words', ['View', 'Random', 'More'].every(w => m.words.includes(w)), m.words);
    check('every count is on screen', m.chips, m);
    check('row buttons fit a thumb', m.target >= 32 && m.gap >= 4, m);
    await p.click('#sbx-open');
    await wait(300);
    check('the drawer takes the focus', await p.evaluate(() => document.getElementById('sbx-side').contains(document.activeElement)));
    await p.keyboard.press('Escape');
    await wait(300);
    check('and gives it back', await p.evaluate(() => document.activeElement.id === 'sbx-open' && document.getElementById('sbx-side').inert));
    await c.close();
  },

  async 'the Token Tool'(check) {
    const c = await context();
    const p = await open(c, '/tokens');
    await p.waitForSelector('#sb-add-list .sbx-add-item');
    const set = () => p.$$eval('#tt-set .tt-item', x => x.map(e => e.dataset.slug).join());
    await p.fill('#sb-filter', 'imp');
    await p.press('#sb-filter', 'Enter');
    check('Enter on "imp" adds the Imp', await set() === 'off-imp', await set());
    await p.click('#tt-clear');
    await p.click('#tt-empty-import');
    await p.keyboard.type('moonfall');
    await p.keyboard.press('Enter');
    await p.waitForFunction(() => document.querySelectorAll('#tt-set .tt-item').length === 3);
    check('a wiki script becomes the set', (await set()).split(',').sort().join() === 'char-1,char-2,off-imp', await set());
    await p.click('#tt-import-open');
    await p.fill('#tt-wiki .tsh-q', 'a set');
    await p.press('#tt-wiki .tsh-q', 'Enter');
    await p.waitForFunction(() => document.querySelectorAll('#tt-set .tt-item').length === 2);
    check('so does a collection', (await set()).split(',').sort().join() === 'char-3,char-4', await set());
    await p.setInputFiles('#tt-import-file', fileJSON([{ id: '_meta', name: 'F' }, 'imp', 'char-9']));
    await p.waitForFunction(() => /char-9/.test([...document.querySelectorAll('#tt-set .tt-item')].map(e => e.dataset.slug).join()));
    check('and a file', (await set()).split(',').sort().join() === 'char-9,off-imp', await set());
    await p.fill('#sb-filter', '');
    await p.click('#sb-filter-toggle');
    await p.click('#sb-filter-bar .filter-chip[data-team=demon], #sb-filter-bar .filter-chip:has-text("Demon")');
    await wait(300);
    const heads = await p.$$eval('#sb-add-list .sbx-add-grouphead', x => x.map(e => e.textContent));
    check('the panel can be filtered', heads.length === 1 && /Demon/.test(heads[0]), heads);
    await p.focus('#tt-tablist .sbx-tab.on');
    await p.keyboard.press('ArrowRight');
    check('its tabs take the arrow keys', await p.evaluate(() => document.activeElement.dataset.tab + document.querySelector('.tt-panes .sbx-pane.on').dataset.tab) === 'printprint');
    check('no errors', !p.errs.length, p.errs);
    await c.close();
  },

  async 'the Token Tool\'s preview'(check) {
    const icon = fs.readFileSync(ROOT + '/assets/art/' + fs.readdirSync(ROOT + '/assets/art').find(f => f.endsWith('.png')));
    const c = await context({ hook: (r, u) => u.pathname.startsWith('/assets/art/') && (r.fulfill({ contentType: 'image/png', body: icon }), true) });
    await c.addInitScript(() => localStorage.setItem('botc_token_set', '["char-9"]'));
    const p = await open(c, '/tokens');
    const size = () => p.$eval('#preview', b => { const i = b.querySelector('img'); return b.children.length + ':' + i.naturalWidth; });
    await p.waitForSelector('#preview img', { state: 'attached', timeout: 90000 });
    check('is drawn', await size() === '1:760', await size());
    await p.click('#tt-tablist [data-tab=adjust]');
    const src = await p.$eval('#preview img', i => i.src);
    await p.$eval('#ga-icon_scale', r => { for (const v of [1.1, 1.2, 1.3]) { r.value = v; r.dispatchEvent(new Event('input', { bubbles: true })); } });
    await p.waitForFunction(s => (document.querySelector('#preview img') || { src: s }).src !== s, src, { timeout: 30000 });
    check('and again when a slider moves', await size() === '1:760', await size());
    check('no errors', !p.errs.length, p.errs);
    await c.close();
  },

  async 'Icon Forge\'s drawer'(check) {
    const c = await context({ phone: true });
    const p = await open(c, '/iconforge');
    await p.waitForFunction(() => document.getElementById('sbx-side').inert);
    await p.click('#sbx-open');
    await wait(300);
    check('opens, with the focus in it', await p.evaluate(() => document.documentElement.classList.contains('if-split') && document.getElementById('sbx-side').contains(document.activeElement)));
    await p.keyboard.press('Escape');
    await wait(200);
    check('Escape shuts it', await p.evaluate(() => !document.documentElement.classList.contains('if-split') && document.activeElement.id === 'sbx-open'));
    check('no errors', !p.errs.length, p.errs);
    await c.close();
  },

  async 'the Grimoire takes the builder\'s script, and keeps it'(check) {
    const own = { 'x-abc': { name: 'Homemade', team: 'minion', ability: 'Each night, wave.', firstNight: 3, reminders: ['WAVED'] } };
    const e = entry('g1', ['char-1', 'char-2', 'off-imp', 'x-abc'], 'MINE');
    Object.assign(e.meta, { ownChars: own, abilities: { 'char-1': 'Reworded for this script.' }, grimoire: { color: '#12384a', dusk: 'The lamps go out' } });
    const other = entry('g2', ['char-5', 'char-6'], 'SECOND');
    const c = await context({ user: 7, acct: account([{ ...e, saved: 1 }, { ...other, saved: 1 }]) });
    await seed(c, [{ ...e, saved: 1 }], 'g1', 7);
    const b = await open(c, '/script');
    await ready(b);
    await wait(500);
    const [p] = await Promise.all([c.waitForEvent('page'), b.click('#sbx-grim')]);
    p.errs = [];
    p.on('pageerror', x => p.errs.push(x.message));
    await grimReady(p);
    let s = await grimScript(p);
    check('signed in, it opens the account\'s script', s.kind === 'builder' && s.name === 'MINE' && s.chars.join() === e.chars.join(), s);
    let text = await grimSheet(p);
    check('with its own character', /Homemade/.test(text) && /Imp/.test(text), text);
    check('and its rewording', /Reworded for this script/.test(text), text);
    // The builder moves on; the game does not.
    await b.evaluate(k => localStorage.setItem(k, JSON.stringify(['char-9'])), key('botc_script', 7));
    await p.reload();
    await grimReady(p);
    check('a reload keeps the characters of the game', /Homemade/.test(await grimSheet(p)));
    await p.keyboard.press('Escape');
    await p.click('[data-act=more]');
    await p.click('[data-act=scripts]');
    await p.waitForSelector('#gm-mine [data-act=builder] >> nth=1');
    const mine = await p.$$eval('#gm-mine [data-act=builder]', x => x.map(n => n.textContent));
    check('My Scripts lists the account\'s', mine.some(m => /SECOND/.test(m)) && !mine.some((m, i) => i && /MINE/.test(m)), mine);
    await p.click('#gm-mine [data-act=builder]:has-text("SECOND")');
    await wait(500);
    s = await grimScript(p);
    check('and opens one', s.name === 'SECOND' && s.chars.join() === 'char-5,char-6', s);
    check('no errors', !p.errs.length, p.errs);
    await c.close();
  },

  async 'the Grimoire opens collections and exported files'(check) {
    const c = await context();
    const p = await open(c, '/grimoire?c=a-set');
    await grimReady(p);
    check('a collection by its link', (await grimScript(p)).name === 'A Set' && /Char 3[\s\S]*Char 4|Char 4[\s\S]*Char 3/.test(await grimSheet(p)));
    await p.keyboard.press('Escape');
    await p.click('[data-act=more]');
    await p.click('[data-act=scripts]');
    await p.fill('#gm-find', 'moonfall');
    await p.waitForSelector('#gm-found [data-id=moonfall]');
    await p.click('#gm-found [data-id=moonfall]');
    await wait(500);
    check('a script by its name', (await grimScript(p)).slug === 'moonfall');
    await p.click('[data-act=more]');
    await p.click('[data-act=scripts]');
    await p.setInputFiles('#gm-file', fileJSON([
      { id: '_meta', name: 'FILE', author: 'z', firstNight: ['dusk', 'wardenodyssey', 'poisoner', 'dawn'] },
      { id: 'wardenodyssey', name: 'Warden', team: 'townsfolk', ability: 'You start knowing.', firstNight: 60, jinxes: [{ id: 'poisoner', reason: 'They argue.' }] },
      'poisoner', 'imp',
      { id: 'botchomebrewwiki', name: 'botchomebrew.wiki', team: 'fabled', ability: 'This script was made on botchomebrew.wiki.' }
    ]));
    await wait(600);
    const text = await grimSheet(p);
    check('a file, without the credits entry', (await grimScript(p)).name === 'FILE' && /Warden/.test(text) && !/made on botchomebrew/.test(text), text);
    check('with its jinx', /They argue/.test(text), text);
    const night = await p.evaluate(() => { document.querySelector('[data-act=sheet][data-id=first]').click(); return document.getElementById('gm-paper').textContent; });
    check('in the file\'s own night order', night.indexOf('Warden') > -1 && night.indexOf('Warden') < night.indexOf('Poisoner'), night);
    check('no errors', !p.errs.length, p.errs);
    await c.close();
  },

  /* The preview draws from stages it kept, the download draws from nothing.
     Any difference is a control whose name is missing from a cache key, or a
     kept canvas that something drew on. The same 200 steps every run. Last,
     because it works the machine hard. */
  async 'Icon Forge\'s preview is the icon it downloads'(check) {
    const c = await context();
    const p = await open(c, '/iconforge');
    const r = await p.evaluate(async () => {
      const E = await import('/assets/iconforge/engine.js'), X = await import('/assets/iconforge/textures.js');
      let seed = 1;
      const rnd = () => { let t = Math.imul((seed = (seed + 0x6d2b79f5) >>> 0) ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
      const pick = a => a[Math.floor(rnd() * a.length)];
      const art = (w, h, draw) => { const n = document.createElement('canvas'); n.width = w; n.height = h; draw(n.getContext('2d')); return n; };
      const line = x => { x.lineWidth = 25; x.strokeRect(80, 60, 160, 140); x.beginPath(); x.arc(160, 130, 25, 0, 7); x.stroke(); };
      const arts = [
        art(360, 280, line),
        art(300, 300, x => { x.fillStyle = '#fff'; x.fillRect(0, 0, 300, 300); x.fillStyle = '#8a2b1c'; x.fillRect(50, 40, 100, 200); line(x); }),
        art(400, 240, x => { x.fillStyle = '#0f0'; x.fillRect(0, 0, 400, 240); x.fillStyle = '#224'; x.fillRect(80, 40, 200, 160); x.fillStyle = '#db7'; x.fillRect(120, 80, 40, 80); })
      ];
      const tex = await Promise.all(['blue', 'traveller_split', 'white'].map(X.loadTexturesFor));
      const start = () => ({ ...E.DEFAULT_OPTIONS, bucketFills: [] });
      const busy = () => ({ ...start(), borderStyle: 'cream', whiteUnderlay: true, hatchIntensity: 0.5, bevel: 0.5 });
      let o = start(), a = 0, t = 0;
      const moves = {};
      document.querySelectorAll('.if-row[data-opt] input[type=range]').forEach(i => {
        const k = i.closest('[data-opt]').dataset.opt, lo = +i.min, st = +i.step || 1, n = Math.round((+i.max - lo) / st);
        moves[k] = () => { o = { ...o, [k]: +(lo + Math.round(rnd() * n) * st).toFixed(4) }; };
      });
      ['invert', 'innerDetails', 'fillHoles', 'whiteUnderlay', 'texTile', 'flipH', 'trim'].forEach(k => { moves[k] = () => { o = { ...o, [k]: !o[k] }; }; });
      Object.entries({ mode: ['auto', 'silhouette'], lineMode: ['dark', 'bright', 'both'], borderStyle: ['white', 'cream'] })
        .forEach(([k, v]) => { moves[k] = () => { o = { ...o, [k]: pick(v) }; }; });
      moves.background = () => { const m = pick(['keep', 'key', 'chroma']); o = { ...o, removeWhiteBg: m === 'key', chromaKey: m === 'chroma' ? [0, 255, 0] : null }; };
      moves.bucket = () => { o = { ...o, bucketFills: o.bucketFills.concat([{ x: rnd(), y: rnd(), fill: pick(['white', 'color', 'hatch']) }]) }; };
      moves.texture = () => { t = Math.floor(rnd() * tex.length); };
      moves.artwork = () => { a = Math.floor(rnd() * arts.length); o = { ...o, bucketFills: [] }; };
      moves.reset = () => { o = pick([start, busy])(); };
      const names = Object.keys(moves), bad = [], kept = E.createIconRenderer();
      const px = n => new Uint32Array(n.getContext('2d').getImageData(0, 0, n.width, n.height).data.buffer);
      const same = why => [1, 2].forEach(ss => {
        const x = px(kept.render(arts[a], o, tex[t], 80, ss)), y = px(E.renderIcon(arts[a], o, tex[t], 80, ss));
        if (x.length !== y.length || x.some((v, i) => v !== y[i])) bad.push(why + ' @' + ss);
      });
      names.forEach(k => { o = busy(); a = t = 0; same('opening'); moves[k](); same(k); });
      for (let i = 0; i < 200; i++) { const k = pick(names); moves[k](); same('step ' + i + ' ' + k); }
      return { controls: names.length, bad: bad.slice(0, 5) };
    });
    check('every control was moved', r.controls > 50, r.controls);
    check('the same pixels at every step', !r.bad.length, r.bad);
    check('no errors', !p.errs.length, p.errs);
    await c.close();
  }
};

/* ── run: a few at a time, each on its own ── */
const began = Date.now();
await new Promise((res, rej) => { server.on('error', rej); server.listen(PORT, res); });
try {
  browser = await chromium.launch();
  const names = Object.keys(T).filter(n => !process.env.ONLY || n.includes(process.env.ONLY));
  const out = new Map();
  let i = 0;
  const worker = async () => {
    while (i < names.length) {
      const n = names[i++], lines = [];
      const mine = (name, ok, got) => { if (!ok) bad++; lines.push((ok ? '  ok    ' : '  FAIL  ') + name + (ok || got === undefined ? '' : '  got ' + JSON.stringify(got))); };
      try { await T[n](mine); } catch (e) { mine('ran to the end', false, String(e.message).split('\n')[0]); }
      out.set(n, lines);
    }
  };
  await Promise.all(Array.from({ length: 5 }, worker));
  names.forEach(n => console.log(n + '\n' + out.get(n).join('\n')));
} finally {
  if (browser) await browser.close();
  server.close();
  server.closeAllConnections?.();
}
console.log((bad ? bad + ' FAILED' : 'all passed') + ', ' + Math.round((Date.now() - began) / 1000) + ' s');
process.exit(bad ? 1 : 0);
