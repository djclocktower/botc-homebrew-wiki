/* Fancy Scripts in a real browser.
 *
 *   node migration/fancyscripts-browser-test.mjs [name part]
 *
 * Needs Playwright with Chromium (local or global). Runs its own static
 * server over this checkout with a mock of the few API routes the page
 * calls: no live data, nothing outside localhost. Each check gets a browser
 * context and a mock account of its own, so they run side by side. Exits
 * non-zero on a failure. The engine has its own test (fancyscripts-test.mjs).
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { randomFillSync } from 'node:crypto';
import { execSync } from 'node:child_process';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
let pw;
try { pw = require('playwright'); } catch { pw = require(execSync('npm root -g').toString().trim() + '/playwright'); }

/* ── the mock site ── */
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webp': 'image/webp', '.png': 'image/png',
  '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf', '.jpg': 'image/jpeg' };
const SCRIPTS = [{ slug: 'alpha', name: 'Alpha Night', author: 'Ana' }, { slug: 'boffin-ball', name: 'Boffin Ball', author: 'José' }, { slug: 'zeta', name: 'Zeta', author: 'Zed' }];
const COLLECTIONS = [{ id: 'odyssey', slug: 'Odyssey', displayName: 'Odyssey', author: 'Ana' }];
const worlds = new Map(); // one per check: its account's designs, the page's design, switches
const world = (id) => {
  if (!worlds.has(id)) worlds.set(id, { designs: new Map(), page: null, clock: 0, designDown: false, badKeys: 0 });
  return worlds.get(id);
};
function api(req, url, w, logged, body) {
  const now = () => new Date(Date.UTC(2026, 0, 1, 0, 0, ++w.clock)).toISOString();
  const p = url.pathname;
  if (p === '/api/me') return logged ? { loggedIn: true, userId: 7, username: 'tester' } : { loggedIn: false };
  if (p === '/api/boot') return { texts: [], announcement: null };
  if (p === '/api/page-json') return [{ id: '_meta', name: 'Wiki ' + url.searchParams.get('slug') }, 'imp', 'chef', 'monk'];
  if (p === '/api/fancy-design') {
    if (req.method === 'GET') return { design: w.page && w.page.design, savedAt: w.page ? w.page.at : '', canSave: logged };
    if (w.page && !body.force && body.base !== w.page.at) return [409, { error: 'moved on', conflict: true, savedAt: w.page.at }];
    w.page = body.remove ? null : { design: body.design, at: now() };
    return { ok: true, savedAt: w.page ? w.page.at : '' };
  }
  if (p === '/api/my-designs' && logged) {
    if (req.method === 'GET') {
      const key = url.searchParams.get('key');
      if (!key) return { owner: 7, designs: [...w.designs].map(([k, d]) => ({ key: k, name: d.name, at: d.at })) };
      if (w.designDown) return [503, {}];
      const d = w.designs.get(key);
      return d ? { owner: 7, ...d } : [404, {}];
    }
    if (body.remove) { w.designs.delete(body.remove); return { ok: true }; }
    if (!body.key.isWellFormed()) w.badKeys++;
    const was = w.designs.get(body.key);
    let copy = '';
    if (was && was.at !== body.base) { copy = was.name + ' (copy)'; w.designs.set(body.key + '~copy', { ...was, name: copy }); }
    const d = { name: body.name, at: now(), design: body.design };
    w.designs.set(body.key, d);
    return { at: d.at, name: d.name, copy };
  }
  return [404, { error: 'stub' }];
}
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  const cookie = req.headers.cookie || '';
  const send = (code, type, data) => { res.writeHead(code, { 'content-type': type, 'cache-control': 'max-age=60' }); res.end(data); };
  const json = (o) => { const [c, b] = Array.isArray(o) && typeof o[0] === 'number' ? o : [200, o]; res.writeHead(c, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(b)); };
  if (url.pathname === '/scripts.json') return json(SCRIPTS);
  if (url.pathname === '/collections.json') return json(COLLECTIONS);
  if (url.pathname.startsWith('/api/')) {
    const chunks = [];
    req.on('data', (d) => chunks.push(d));
    req.on('end', () => {
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {};
      json(api(req, url, world((/world=(\w+)/.exec(cookie) || [])[1]), /uid=7/.test(cookie), body));
    });
    return undefined;
  }
  let file = path.normalize(path.join(root, decodeURIComponent(url.pathname)));
  if (!path.extname(file)) file += '.html';
  if (!file.startsWith(root) || !fs.existsSync(file)) return send(404, 'text/plain', 'no');
  return send(200, TYPES[path.extname(file)] || 'application/octet-stream', fs.readFileSync(file));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const origin = 'http://localhost:' + server.address().port;

/* ── helpers ── */
// noise does not compress, so a picture of a known weight
function png(w, h) {
  const raw = randomFillSync(Buffer.alloc((w * 3 + 1) * h));
  for (let y = 0; y < h; y++) raw[y * (w * 3 + 1)] = 0;
  const chunk = (type, data) => {
    const td = Buffer.concat([Buffer.from(type), data]);
    const len = Buffer.alloc(4), crc = Buffer.alloc(4);
    len.writeUInt32BE(data.length); crc.writeUInt32BE(zlib.crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head[8] = 8; head[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(raw, { level: 1 })), chunk('IEND', Buffer.alloc(0))]);
}
const dataUrl = (w, h) => 'data:image/png;base64,' + png(w, h).toString('base64');
const small = dataUrl(8, 8);
const ART = { title: dataUrl(900, 760), sticker: dataUrl(900, 760) }; // over localStorage's 5 MB together
const sheet = (name, ...ids) => [{ id: '_meta', name }, ...(ids.length ? ids : ['imp', 'chef', 'monk', 'baron'])];
const design = (name, options, assets, fonts) => ({ v: 2, app: 'fancyscripts', key: 'name:' + name, options, assets: assets || {}, fonts: fonts || {}, script: sheet(name), sourceLabel: 'x' });
const bigDesign = (name) => design(name, {
  el: { title: { src: 'asset:t1' } },
  custom: [{ id: 's1', type: 'image', page: 'front:0', src: 'asset:s1', name: 'big', x: 50, y: 50, w: 20 }],
}, { t1: ART.title, s1: ART.sticker });

const browser = await pw.chromium.launch();
let seq = 0;
async function open({ user, query, phone, offsite } = {}) {
  const id = 'w' + ++seq;
  const ctx = await browser.newContext({ acceptDownloads: true, viewport: { width: 1400, height: 900 }, ...(phone ? { viewport: { width: 390, height: 800 }, hasTouch: true, isMobile: true } : {}) });
  const cookies = [['world', id]].concat(user ? [['uid', '7'], ['botc_li', '1']] : []);
  await ctx.addCookies(cookies.map(([name, value]) => ({ name, value, url: origin })));
  await ctx.route((u) => u.hostname !== 'localhost', offsite || ((r) => r.abort()));
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('dialog', (d) => d.accept());
  const go = async (q) => {
    await page.goto(origin + '/fancyscripts' + (q || ''));
    await page.waitForFunction(() => window.FancyScripts && FancyScripts.derived().characters.length && document.querySelector('#fs-sheet-wrap [data-fs-drag]'));
  };
  await go(query);
  return { ctx, page, w: world(id), go, errors,
    loadFile: async (json) => {
      await page.locator('#fs-file').setInputFiles({ name: 'x.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(json)) });
    },
    opts: () => page.evaluate(() => FancyScripts.options()),
    titleArt: () => page.waitForFunction(() => { const i = document.querySelector('#fs-sheet-wrap [data-fs-drag="el:title"]'); return i && i.tagName === 'IMG' && i.src.startsWith('data:'); }, null, { timeout: 8000 }),
    until: async (fn, what) => {
      for (let i = 0; i < 100; i++) { if (await fn()) return; await page.waitForTimeout(80); }
      assert.fail('timed out: ' + what);
    },
  };
}

const tests = {
  async 'a design with null elements opens'() {
    const t = await open();
    const d = design('Holes', { custom: [null, { id: 'k', type: 'text', page: 'front:0', text: 'Kept', x: 50, y: 50, size: 60 }], back: { texts: [null, { text: 'Back', x: 50, y: 50, size: 90 }] } });
    await t.loadFile(d);
    await t.until(async () => (await t.opts()).custom.length === 1, 'the design loads');
    await t.page.evaluate(() => FancyScripts.page('back'));
    await t.page.waitForSelector('#fs-sheet-wrap [data-fs-drag="back:0"]');
    return t;
  },

  async 'uploads too big for localStorage survive a reload'() {
    const t = await open();
    await t.loadFile(bigDesign('Big'));
    await t.titleArt();
    await t.until(() => t.page.evaluate(() => (localStorage.getItem('botc_fancy_v2') || '').includes('"slim":true')), 'the slim autosave');
    await t.page.waitForTimeout(400);
    await t.go();
    await t.titleArt();
    return t;
  },

  async 'a design missing its uploads never replaces the account\'s copy'() {
    const t = await open({ user: true });
    await t.loadFile(bigDesign('Mine'));
    await t.titleArt();
    const save = () => t.page.locator('#fs-cloud-save').evaluate((b) => b.click());
    const stored = () => { const d = t.w.designs.get('name:Mine'); return d && Object.keys(d.design.assets).length; };
    await save();
    await t.until(() => stored() === 2, 'the first save');
    // the browser loses its half: the kept uploads and the unsent queue
    const strip = async () => {
      await t.page.goto(origin + '/404');
      await t.page.evaluate(async () => {
        for (const d of await indexedDB.databases()) await new Promise((r) => { const q = indexedDB.deleteDatabase(d.name); q.onsuccess = q.onerror = q.onblocked = r; });
      });
    };
    // unreachable: the edit waits, the account's copy stays whole
    await strip();
    t.w.designDown = true;
    await t.go();
    await t.page.evaluate(() => FancyScripts.patch({ nameSize: 1.3 }));
    await t.page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await save();
    await t.page.waitForTimeout(700);
    assert.equal(stored(), 2);
    assert.match(await t.page.textContent('#fs-save-hint'), /missing/);
    // reachable again: the pictures come back, and the edit is saved with them
    await strip();
    t.w.designDown = false;
    await t.go();
    await t.titleArt();
    await t.page.evaluate(() => FancyScripts.patch({ nameSize: 1.4 }));
    await save();
    await t.until(() => t.w.designs.get('name:Mine').design.options.nameSize === 1.4, 'the edit is saved');
    assert.equal(stored(), 2);
    return t;
  },

  async '"Back to" brings a design back with its uploads'() {
    const t = await open();
    await t.loadFile(bigDesign('First'));
    await t.titleArt();
    await t.page.evaluate(() => FancyScripts.patch({ nameSize: 1.2 }));
    await t.page.evaluate((s) => FancyScripts.load(s, 'second'), sheet('Second'));
    await t.page.waitForTimeout(300);
    await t.page.getByRole('button', { name: 'Back to' }).click();
    await t.titleArt();
    assert.equal((await t.opts()).nameSize, 1.2);
    return t;
  },

  async 'a new script starts without the last one\'s uploads'() {
    const t = await open();
    const font = 'data:font/woff2;base64,' + fs.readFileSync(path.join(root, 'assets/fancyscripts/fonts/Dumbledor-400.woff2')).toString('base64');
    const d = design('One', { el: { title: { src: 'asset:a' } }, bg: { mode: 'custom', src: 'asset:a' }, fontName: 'upload:Mine',
      custom: [{ id: 'k', type: 'text', page: 'front:0', text: 'Note', x: 50, y: 50, size: 60, font: 'upload:Mine' }] }, { a: small }, { Mine: font });
    await t.loadFile(d);
    await t.titleArt();
    await t.page.evaluate((s) => FancyScripts.load(s, 'two'), sheet('Two'));
    const o = await t.opts();
    assert.ok(!/asset:|upload:/.test(JSON.stringify(o)), 'no upload is still referenced');
    assert.equal(o.bg.mode, 'parchment');
    // a text brought over brings its font
    await t.page.getByRole('button', { name: /Bring it over/ }).click();
    assert.equal(await t.page.locator('style[data-fs-font="Mine"]').count(), 1);
    return t;
  },

  async 'looking at a character or the back cover keeps Redo'() {
    const t = await open();
    const patch = (p) => t.page.evaluate((x) => FancyScripts.patch(x), p);
    await patch({ sidebarColor: '#5a0a0a' });
    await patch({ nameSize: 1.4 });
    await t.page.click('#fs-undo');
    await t.page.waitForTimeout(100);
    await t.page.locator('#fs-sheet-wrap [data-fs-drag^="char:"]').nth(3).click();
    await t.page.evaluate(() => FancyScripts.page('back'));
    await t.page.waitForSelector('#fs-sheet-wrap [data-fs-drag^="back:"]');
    let o = await t.opts();
    assert.deepEqual(o.chars, {});
    assert.equal(o.back.bgColor, '#5a0a0a');
    await t.page.click('#fs-redo');
    o = await t.opts();
    assert.equal(o.nameSize, 1.4);
    assert.equal(o.back.bgColor, '#5a0a0a');
    return t;
  },

  async 'a pinch zooms and moves nothing'() {
    const t = await open({ phone: true });
    const cdp = await t.ctx.newCDPSession(t.page);
    const touch = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y], id) => ({ x, y, id })) });
    const at = (q) => t.page.evaluate((s) => { const b = document.querySelector(`#fs-sheet-wrap [data-fs-drag^="${s}"]`).getBoundingClientRect(); return { x: b.x, y: b.y, width: b.width, height: b.height }; }, q);
    const zoomed = async () => !(await t.page.textContent('#fs-zoom-val')).startsWith('fit');
    const before = await t.opts();
    for (const q of ['el:title', 'char:']) {
      const r = await at(q);
      const x = r.x + r.width / 2, y = r.y + r.height / 2;
      await touch('touchStart', [[x, y]]);
      await touch('touchMove', [[x + 8, y + 8]]);
      await touch('touchStart', [[x + 8, y + 8], [x + 40, y + 70]]);
      for (let i = 1; i <= 6; i++) { await touch('touchMove', [[x + 8 - 3 * i, y + 8 - 3 * i], [x + 40 + 3 * i, y + 70 + 5 * i]]); await t.page.waitForTimeout(16); }
      await touch('touchEnd', []);
      await t.until(zoomed, 'it zooms');
      await t.page.locator('#fs-zoom-fit').evaluate((b) => b.click());
      await t.page.waitForTimeout(150);
    }
    const o = await t.opts();
    assert.deepEqual([o.el, o.chars], [before.el, before.chars]);
    // one finger still drags
    const r = await at('el:title');
    const x = Math.min(200, r.x + r.width / 2), y = r.y + r.height / 2;
    await touch('touchStart', [[x, y]]);
    for (let i = 1; i <= 5; i++) await touch('touchMove', [[x, y + 6 * i]]);
    await touch('touchEnd', []);
    await t.until(async () => ((await t.opts()).el.title || {}).dy > 0, 'a one-finger drag');
    return t;
  },

  async 'rebuilt panels keep the keyboard\'s place'() {
    const t = await open();
    const focused = () => t.page.evaluate(() => { const e = document.activeElement; return (e.getAttribute('aria-label') || e.textContent || e.tagName).trim(); });
    await t.page.locator('#fs-tabs button').last().focus();
    await t.page.keyboard.press('Enter');
    await t.page.waitForTimeout(150);
    assert.equal(await focused(), 'Back Cover');
    await t.page.locator('#fs-tabs button').first().click();
    const el = t.page.locator('#fs-elements-box select').first();
    await el.focus();
    await el.selectOption('el:title');
    assert.equal(await focused(), 'Element');
    await t.page.evaluate(() => { document.getElementById('fs-chars-box').closest('details').open = true; });
    const ch = t.page.getByRole('combobox', { name: 'Character', exact: true });
    await ch.focus();
    await ch.selectOption('imp');
    assert.equal(await focused(), 'Character');
    const hide = t.page.getByLabel('Hide from every page');
    await hide.focus();
    await t.page.keyboard.press('Space');
    assert.equal(await t.page.evaluate(() => document.activeElement.type), 'checkbox');
    return t;
  },

  async 'the colour picker works from the keyboard'() {
    const t = await open();
    await t.page.evaluate(() => { document.getElementById('fs-colors-box').closest('details').open = true; });
    const swatch = t.page.getByRole('button', { name: 'Ribbon colour' });
    await swatch.focus();
    await t.page.keyboard.press('Enter');
    const sv = t.page.getByRole('slider', { name: 'Saturation and brightness' }).and(t.page.locator(':visible'));
    await sv.focus();
    const was = (await t.opts()).sidebarColor;
    for (let i = 0; i < 3; i++) await t.page.keyboard.press('Shift+ArrowUp');
    assert.match(await sv.getAttribute('aria-valuetext'), /brightness \d+%/);
    const now = (await t.opts()).sidebarColor;
    assert.notEqual(now, was);
    await t.page.keyboard.press('Control+z');
    assert.notEqual((await t.opts()).sidebarColor, now);
    await t.page.keyboard.press('Control+y');
    assert.equal((await t.opts()).sidebarColor, now);
    await swatch.focus();
    await t.page.keyboard.press('Enter');
    await sv.focus();
    await t.page.keyboard.press('Escape');
    assert.equal(await sv.count(), 0);
    assert.ok(await swatch.evaluate((e) => e === document.activeElement));
    assert.equal(await t.page.getByRole('button', { name: 'Pick a colour' }).count(), 0);
    assert.ok(await t.page.evaluate(() => ['fs-toast', 'fs-progress'].every((id) => document.getElementById(id).closest('[role="status"]:not([hidden])'))));
    return t;
  },

  async 'an export names the pictures that did not load'() {
    const t = await open();
    await t.page.evaluate(() => FancyScripts.load([{ id: '_meta', name: 'Ico', logo: 'https://gone.example/logo.png' }, 'imp',
      { id: 'hb', name: 'Homebrewer', team: 'townsfolk', ability: 'x', image: 'https://gone.example/a.png' }], 'x'));
    await t.page.waitForTimeout(500);
    const [d] = await Promise.all([t.page.waitForEvent('download'), t.page.click('#fs-export-share')]);
    assert.match(d.suggestedFilename(), /\.jpg$/);
    const said = t.page.locator('#fs-alert span');
    await said.waitFor();
    assert.match(await said.textContent(), /Homebrewer/);
    assert.match(await said.textContent(), /logo/);
    return t;
  },

  async 'an export draws copies of the recoloured art'() {
    const t = await open();
    await t.page.evaluate(() => {
      window.seen = [];
      const look = async (node) => {
        FancyScripts.render(); // the preview takes its canvases back
        await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 50)));
        window.seen.push(node.querySelectorAll('canvas').length);
        return 'data:image/jpeg;base64,/9j/';
      };
      window.htmlToImage = { toJpeg: look, toPng: look };
      FancyScripts.patch({ sidebarColor: '#5a0a0a' });
    });
    for (const page of ['front:0', 'back']) {
      await t.page.evaluate((p) => FancyScripts.page(p), page);
      await Promise.all([t.page.waitForEvent('download'), t.page.click('#fs-export-share')]);
    }
    assert.deepEqual(await t.page.evaluate(() => window.seen), [1, 1]);
    return t;
  },

  /* Compares what the browser is given to draw, not the pictures: Chromium
     may smooth the same icon a shade differently from one run to the next. */
  async 'an export draws the same markup as one that copies every property'() {
    const t = await open();
    await t.page.evaluate(async () => {
      // two copies of the library: each keeps the first property list it is given
      const src = await (await fetch('assets/fancyscripts/vendor/html-to-image.min.js')).text();
      const lib = () => { const box = {}; new Function('exports', 'module', src)(box, {}); return box; };
      const ours = lib(), full = lib();
      const plain = (url) => {
        const doc = new DOMParser().parseFromString(decodeURIComponent(url.slice(url.indexOf(',') + 1)), 'image/svg+xml');
        let vars = 0;
        for (const n of doc.querySelectorAll('[style]')) {
          for (const k of [...n.style]) if (k.startsWith('--')) { vars++; n.style.removeProperty(k); }
        }
        return { vars, nodes: doc.querySelectorAll('[style]').length, text: new XMLSerializer().serializeToString(doc) };
      };
      window.seen = [];
      window.htmlToImage = { toJpeg: async (node, o) => {
        const { includeStyleProperties, ...rest } = o;
        const a = plain(await ours.toSvg(node, { ...o, skipFonts: true })), b = plain(await full.toSvg(node, { ...rest, skipFonts: true }));
        window.seen.push({ nodes: a.nodes, vars: a.vars, without: b.vars, reads: a.text.includes('var(--'), same: a.text === b.text });
        return 'data:image/jpeg;base64,/9j/';
      } };
      FancyScripts.patch({ titleStyle: 'gradient', night: { first: true, other: true }, jinxPage: { enabled: true }, sidebarColor: '#5a0a0a',
        custom: [{ id: 'k', type: 'text', page: 'all', text: 'Tilted', x: 40, y: 60, size: 120, strokeW: 2, rotate: -18, opacity: 0.6, blend: 'multiply' }] });
    });
    const pages = await t.page.evaluate(() => FancyScripts.pages());
    const shots = [['classic', pages], ['columns', ['front:0']], ['app', ['front:0']]].flatMap(([style, list]) => list.map((p) => [style, p]));
    for (const [style, p] of shots) {
      await t.page.evaluate(([s, k]) => { FancyScripts.patch({ sheetStyle: s }); FancyScripts.page(k); }, [style, p]);
      await Promise.all([t.page.waitForEvent('download', { timeout: 120000 }), t.page.click('#fs-export-share')]);
      const s = await t.page.evaluate(() => window.seen.at(-1));
      const what = style + ' ' + p + ' ' + JSON.stringify(s);
      assert.ok(s.nodes > 3 && s.without > 1000, what);
      assert.equal(s.vars, 0, 'variables copied: ' + what);
      assert.ok(s.same && !s.reads, 'the picture changed: ' + what);
    }
    return t;
  },

  async 'the script picker searches, by keyboard and by touch'() {
    const t = await open();
    const box = t.page.getByRole('combobox', { name: 'Find a published script' });
    await box.focus();
    await t.page.waitForSelector('.fs-pick-opt');
    assert.equal(await t.page.locator('.fs-pick-opt').count(), 4);
    await t.page.keyboard.type('jose');
    assert.deepEqual(await t.page.locator('.fs-pick-opt').allTextContents(), ['Boffin Ball by José']);
    await t.page.keyboard.press('Enter');
    await t.until(() => t.page.evaluate(() => FancyScripts.derived().meta.name === 'Wiki boffin-ball'), 'the script loads');
    assert.equal(await box.inputValue(), 'Boffin Ball by José');
    await t.page.keyboard.press('ArrowDown');
    await t.page.keyboard.press('ArrowDown');
    await t.page.keyboard.press('Escape');
    assert.equal(await box.inputValue(), 'Boffin Ball by José');
    const m = await open({ phone: true });
    await m.page.tap('#sbx-open');
    await m.page.tap('#fs-wiki-script');
    await m.page.locator('#fs-wiki-script').fill('odys');
    await m.page.tap('.fs-pick-opt');
    await m.until(() => m.page.evaluate(() => FancyScripts.derived().meta.name === 'Wiki odyssey'), 'the collection loads');
    assert.deepEqual(m.errors, []);
    await m.ctx.close();
    return t;
  },

  async 'saving over a newer page design asks first'() {
    const t = await open({ user: true, query: '?s=alpha' });
    const theirs = (n) => ({ design: { v: 2, app: 'fancyscripts', key: 'wiki:alpha', options: { nameSize: n }, assets: {}, fonts: {} }, at: 'other-' + n });
    const save = () => t.page.locator('#fs-wiki-save-btn').click();
    const dlg = t.page.locator('dialog.fs-ask');
    await save();
    await t.until(() => t.w.page, 'the first save');
    t.w.page = theirs(1.11);
    await save();
    await dlg.getByRole('button', { name: 'Cancel' }).click();
    await t.page.waitForTimeout(100);
    assert.equal(t.w.page.at, 'other-1.11');
    await save();
    await dlg.getByRole('button', { name: 'Keep a copy first' }).click();
    await t.until(() => t.w.page.at !== 'other-1.11', 'theirs is replaced');
    const kept = [...t.w.designs.values()].find((d) => d.design.options.nameSize === 1.11);
    assert.ok(kept && kept.design.script.length, 'theirs is in My designs, with its script');
    t.w.page = theirs(1.22);
    await save();
    await dlg.getByRole('button', { name: 'Replace it' }).click();
    await t.until(() => t.w.page.at !== 'other-1.22', 'theirs is replaced');
    await save(); // on the base just written: no question
    await t.page.waitForTimeout(200);
    assert.equal(await dlg.count(), 0);
    return t;
  },

  async 'a name cut inside an emoji still saves'() {
    const t = await open({ user: true });
    const name = 'n'.repeat(114) + '\u{1F383}' + 'tail';
    await t.page.evaluate((s) => FancyScripts.load(s, 'x'), sheet(name));
    await t.until(() => t.w.designs.size || t.page.locator('#fs-cloud-save').evaluate((b) => { b.click(); return false; }), 'it is saved');
    assert.equal(t.w.badKeys, 0);
    return t;
  },

  async 'the decorations are fetched when they are opened, and again if that failed'() {
    for (const phone of [false, true]) {
      const t = await open({ phone });
      const asked = [];
      const thumb = /(first|other)night/; // the App view's small ones, near enough to load at once
      t.page.on('request', (r) => { const u = r.url(); if (u.includes('/decor/') && !thumb.test(u)) asked.push(u); });
      await t.go(); // a second look, with the listener on from the start
      await t.page.waitForTimeout(700);
      assert.deepEqual(asked, [], 'nothing is fetched for a closed gallery');
      // the connection drops as the gallery opens
      let down = true;
      await t.ctx.route('**/decor/**', (r) => (down ? r.abort() : r.continue()));
      if (phone) { await t.page.tap('#sbx-open'); await t.page.waitForTimeout(300); }
      await t.page.getByRole('button', { name: '+ Decoration' }).click();
      const loaded = () => t.page.evaluate(() => [...document.querySelectorAll('#fs-elements-box .fs-art img')]
        .filter((i) => i.naturalWidth && !/(first|other)night/.test(i.src)).length);
      await t.until(() => asked.length > 3, 'opening the gallery asks for its pictures');
      assert.equal(await loaded(), 0);
      down = false;
      await t.until(loaded, 'the pictures come back on their own');
      // the last one loads once it is scrolled to
      const last = t.page.locator('#fs-elements-box .fs-art img').last();
      await last.scrollIntoViewIfNeeded();
      await t.until(() => last.evaluate((i) => i.complete && i.naturalWidth > 0), 'the last picture');
      assert.deepEqual(t.errors, []);
      if (phone) return t;
      await t.ctx.close();
    }
  },

  async 'an export waits for a decoration nobody has looked at'() {
    const t = await open();
    const src = 'assets/fancyscripts/decor/website/clocktower.png';
    await t.ctx.route('**/clocktower.png', async (r) => { await new Promise((ok) => setTimeout(ok, 1500)); await r.continue(); });
    const d = design('Tower', { custom: [{ id: 'k', type: 'image', page: 'front:0', src, name: 'tower', x: 50, y: 50, w: 40 }] });
    await t.page.evaluate(() => {
      const look = async (node) => {
        window.drawn = [...node.querySelectorAll('img')].filter((i) => i.src.includes('clocktower')).map((i) => i.complete && i.naturalWidth > 0);
        return 'data:image/jpeg;base64,/9j/';
      };
      window.htmlToImage = { toJpeg: look, toPng: look };
    });
    await t.loadFile(d);
    await t.until(async () => (await t.opts()).custom.length === 1, 'the design loads');
    await Promise.all([t.page.waitForEvent('download'), t.page.click('#fs-export-share')]);
    assert.deepEqual(await t.page.evaluate(() => window.drawn), [true]);
    return t;
  },

  async 'on a phone every page tab is in view over the settings'() {
    const t = await open({ phone: true });
    await t.page.evaluate(() => FancyScripts.patch({ night: { first: true, other: true, combined: false } }));
    await t.page.tap('#sbx-open');
    await t.page.waitForTimeout(400);
    const m = await t.page.evaluate(() => {
      const r = (e) => { const b = e.getBoundingClientRect(); return { top: b.top, bottom: b.bottom, right: b.right }; };
      return { bar: r(document.getElementById('fs-splitbar')), page: r(document.getElementById('fs-scroll')), side: r(document.getElementById('sbx-side')),
        undo: document.getElementById('fs-undo').getBoundingClientRect().left, tabs: [...document.querySelectorAll('#fs-tabs button')].map(r) };
    });
    assert.ok(m.tabs.length >= 4);
    assert.ok(m.tabs.every((x) => x.top >= m.page.bottom - 1 && x.bottom <= m.side.top + 1 && x.right <= m.undo + 1), JSON.stringify(m));
    return t;
  },

  async 'the page ticks read in page order'() {
    const t = await open();
    const text = await t.page.locator('#fs-pages-box').textContent();
    const at = ['First Night sheet', 'Other Nights sheet', 'Both nights', 'Jinxes', 'Back cover', 'Page shape'].map((s) => text.indexOf(s));
    assert.deepEqual(at, [...at].sort((a, b) => a - b));
    assert.ok(at[0] >= 0);
    return t;
  },
};

const wanted = Object.entries(tests).filter(([name]) => name.includes(process.argv[2] || ''));
let failures = 0;
const queue = wanted.slice();
await Promise.all(Array.from({ length: 4 }, async () => {
  for (let next = queue.shift(); next; next = queue.shift()) {
    const [name, run] = next;
    try {
      const t = await run();
      assert.deepEqual(t.errors, [], 'page errors');
      await t.ctx.close();
      console.log('ok   ' + name);
    } catch (e) { failures++; console.log('FAIL ' + name + '\n     ' + String((e && e.message) || e).split('\n').slice(0, 6).join('\n     ')); }
  }
}));
await browser.close();
server.close();
console.log(failures ? failures + ' failure(s)' : 'all ' + wanted.length + ' passed');
process.exit(failures ? 1 : 0);
