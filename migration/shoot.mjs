/* The wiki on this machine, and pictures of it: the real Worker on a made-up
   database (tests/worker-fixture.mjs, filled from the repo's seed JSON), the
   working copy's files, Chromium. Nothing leaves the machine, no build needed.

     node migration/shoot.mjs /script /c/jackal            phone and desktop, light
     node migration/shoot.mjs all --dark --phone           every page in PAGES
     node migration/shoot.mjs /account --as member --full  signed in (or --as admin)
     node migration/shoot.mjs --run my-check.mjs           drive it yourself, below
     node migration/shoot.mjs --serve 8765                 only the server

   Writes PNGs and one contact sheet (sheet.png) to --out (default .build/shots),
   and prints page errors, failed requests and pages wider than the screen. Exits
   1 when a page threw or did not load.

   --run takes a module: export default async ({ open, shot, origin, wiki }) => {}
     const page = await open('/script', { phone, dark, as });   settled
     await page.settled();   after a click: until nothing is loading or moving
     await shot(page, 'name');
   Prefer page.settled() or waitForSelector to a fixed wait. */
import http from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import { existsSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { execSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { extname, resolve, sep } from 'node:path';
import { fixture } from './tests/worker-fixture.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.gif': 'image/gif', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.otf': 'font/otf', '.wasm': 'application/wasm', '.txt': 'text/plain', '.xml': 'application/xml' };
const PAGES = ['/', '/all-characters', '/team?t=demon', '/tag?t=Information', '/tags', '/scripts', '/all-collections', '/creators', '/search?q=imp',
  '/jinxes', '/recent', '/news', '/articles', '/tools', '/script', '/tokens', '/fancyscripts', '/grimoire', '/grimforge', '/iconforge', '/galleries', '/starlit',
  '/mass-upload', '/create', '/edit?c=jackal', '/publish-script', '/publish-collection', '/publish-page?article=1', '/account', '/messages', '/drafts', '/favorites',
  '/history?type=character&slug=jackal', '/rules', '/login', '/no-such-page', '/c/jackal', '/s/fall-of-rome', '/collection/{collection}', '/news/hello', '/p/guide', '/u/member'];

/* ---- the wiki ---- */
function fileFor(path) {
  // The hashed names the Worker prints are the working copy's own files here.
  path = path.replace(/^\/assets\/immutable\/(.+)\.[0-9a-f]{20}\.(js|css)$/, '/assets/$1.$2').replace(/^\/assets\/immutable\//, '/assets/');
  // Only what the build publishes: assets/, characters/ and the root's pages.
  if (!/^\/(?:(?:assets|characters)\/.+|[^/]+\.(?:html|json|txt|xml|ico|png|webmanifest))$/.test(path)) return null;
  const file = resolve(root, '.' + path);
  return file.startsWith(root) && !file.includes(sep + '.') && existsSync(file) && statSync(file).isFile() ? file : null;
}
function bucket() {
  const objects = new Map();
  const view = (key, o, body) => o && ({ key, size: o.bytes.length, etag: o.etag, httpEtag: '"' + o.etag + '"', uploaded: o.at, httpMetadata: o.http, customMetadata: o.custom,
    writeHttpMetadata(h) { if (o.http.contentType) h.set('Content-Type', o.http.contentType); if (o.http.cacheControl) h.set('Cache-Control', o.http.cacheControl); },
    ...(body ? { body: o.bytes, async arrayBuffer() { return new Uint8Array(o.bytes).buffer; }, async text() { return o.bytes.toString(); }, async json() { return JSON.parse(o.bytes); } } : {}) });
  return {
    async put(key, body, options = {}) {
      const bytes = Buffer.from(typeof body === 'string' ? body : await new Response(body).arrayBuffer());
      const o = { bytes, etag: createHash('md5').update(bytes).digest('hex'), at: new Date(), http: options.httpMetadata || {}, custom: options.customMetadata || {} };
      objects.set(key, o); return view(key, o);
    },
    async get(key) { return view(key, objects.get(key), true) || null; },
    async head(key) { return view(key, objects.get(key)) || null; },
    async delete(keys) { for (const key of [].concat(keys)) objects.delete(key); },
    async list({ prefix = '' } = {}) { return { objects: [...objects].filter(([k]) => k.startsWith(prefix)).map(([k, o]) => view(k, o)), truncated: false }; }
  };
}
async function seed(f) {
  const seedFile = async name => JSON.parse(await readFile(resolve(root, name + '.json'), 'utf8'));
  const [characters, collections, scripts] = await Promise.all(['characters', 'collections', 'scripts'].map(seedFile));
  f.db.exec('BEGIN');
  for (const [id, name, admin] of [[1, 'admin', 1], [2, 'member', 0]]) {
    f.db.prepare("INSERT INTO users(id,username,password_hash,is_admin,display_name,email,email_verified) VALUES(?,?,'',?,?,?,1)").run(id, name, admin, name[0].toUpperCase() + name.slice(1), name + '@example.com');
    f.state.sessions.set('sess:' + name, { userId: id, username: name, isAdmin: !!admin });
  }
  for (const c of characters) f.insert('characters', c.slug, c);
  // By id: one old key has a dash in it, which Node will not put in a header.
  for (const c of collections) f.insert('collections', c.id, { ...c, slug: c.id });
  for (const s of scripts) f.insert('scripts', s.slug, s);
  f.insert('characters', 'unfinished', { slug: 'unfinished', name: 'Unfinished', team: 'minion', ability: 'Each night, wait.' }, 'draft');
  f.db.exec("UPDATE characters SET owner_id=2 WHERE slug IN ('jackal','unfinished'); UPDATE scripts SET owner_id=2 WHERE slug='fall-of-rome'");
  f.db.exec('COMMIT');
  await f.hooks.ensurePagesTable(f.env);
  await f.request('/api/news');   // makes the table
  const prose = JSON.stringify({ body: '== A heading ==\n\nSome text with a [[Jackal]] in it.\n\n- one\n- two', blurb: 'A short summary.', summary: 'A short summary.', author: 'Member' });
  try { f.db.prepare("INSERT INTO pages(slug,title,parent_type,parent_slug,author,owner_id,data,status) VALUES('guide','A Guide','article','','Member',2,?,'published')").run(prose); } catch (e) { console.log('seed: no article, ' + e.message); }
  try { f.db.prepare("INSERT INTO news(slug,title,data,status,published_at) VALUES('hello','Hello','" + prose.replace(/'/g, "''") + "','published','2026-09-09 00:00:00')").run(); } catch (e) { console.log('seed: no news, ' + e.message); }
  await f.hooks.bumpContentVersion(f.env);
  return { slugs: { collection: collections[0].id }, rules: (await (await f.request('/api/rules')).json()).version };
}
export async function startWiki(port = 0) {
  const f = await fixture();
  f.env.ART = bucket();
  Object.assign(f.env.SESSIONS, {
    async put(key, value) { let v = value; try { v = JSON.parse(value); } catch { /* a bare string */ } f.state.sessions.set(key, v); },
    async delete(key) { f.state.sessions.delete(key); }, async list() { return { keys: [], list_complete: true }; }
  });
  // Cloudflare's asset server: clean addresses, and files as bytes.
  f.env.ASSETS.fetch = async request => {
    const path = decodeURIComponent(new URL(request.url || request).pathname);
    const file = fileFor(path) || (path === '/' ? fileFor('/index.html') : !extname(path) && fileFor(path + '.html'));
    return file ? new Response(await readFile(file), { headers: { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream' } }) : new Response('Not found', { status: 404 });
  };
  const seeded = await seed(f);
  const server = http.createServer(async (req, res) => {
    try {
      const path = decodeURIComponent(req.url.split('?')[0]);
      const file = path.startsWith('/assets/') && !path.startsWith('/assets/logo/') && req.method === 'GET' && fileFor(path);
      if (file) { res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' }); return res.end(await readFile(file)); }
      const chunks = []; for await (const c of req) chunks.push(c);
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) if (!/^(host|connection|content-length|accept-encoding|transfer-encoding|keep-alive|upgrade)$/.test(k)) headers.set(k, String(v));
      // The Worker refuses a write from another site, and this address is one.
      if (headers.get('origin')) headers.set('origin', 'https://botchomebrew.wiki');
      const answer = await f.safeRequest(req.url, { method: req.method, headers, redirect: 'manual', ...(chunks.length ? { body: Buffer.concat(chunks) } : {}) });
      const out = {};
      answer.headers.forEach((v, k) => { if (k !== 'set-cookie' && k !== 'strict-transport-security') out[k] = v; });
      if (out.location) out.location = out.location.replace('https://botchomebrew.wiki', '');
      const cookies = answer.headers.getSetCookie(); if (cookies.length) out['set-cookie'] = cookies;
      res.writeHead(answer.status, out); res.end(Buffer.from(await answer.arrayBuffer()));
    } catch (e) { res.writeHead(500, { 'Content-Type': 'text/plain' }); res.end(String(e && e.stack || e)); }
  });
  await new Promise((ok, no) => { server.on('error', no); server.listen(port, '127.0.0.1', ok); });
  return { ...f, ...seeded, origin: 'http://localhost:' + server.address().port, async stop() { server.closeAllConnections(); await new Promise(r => server.close(r)); await Promise.allSettled(f.background); f.db.close(); } };
}

/* ---- the browser ---- */
function playwright() {
  const require = createRequire(import.meta.url);
  try { return require('playwright'); } catch { return require(execSync('npm root -g').toString().trim() + '/playwright'); }
}
const STILL = '*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}';
export async function startBrowser(wiki) {
  const browser = await playwright().chromium.launch();
  async function open(path, { phone = false, dark = false, as = '' } = {}) {
    const context = await browser.newContext({ viewport: phone ? { width: 390, height: 844 } : { width: 1280, height: 900 }, isMobile: phone, hasTouch: phone, reducedMotion: 'reduce', serviceWorkers: 'block', acceptDownloads: true });
    const who = as || (dark ? 'member' : '');   // dark mode is a signed-in setting
    if (who) await context.addCookies([{ name: 'botc_session', value: who, url: wiki.origin, httpOnly: true }, { name: 'botc_li', value: '1', url: wiki.origin }]);
    if (who) await wiki.request('/api/account/dark', { method: 'POST', headers: { Cookie: 'botc_session=' + who, 'Content-Type': 'application/json' }, body: JSON.stringify({ on: dark }) });
    // Same tiles and picks every time, so two runs can be compared.
    // The rules are agreed to, or their pop-up covers Create and Edit.
    await context.addInitScript(({ on, rules }) => { try { localStorage.setItem('botc_rules_ack', rules); } catch { /* no storage */ } let s = 12345; Math.random = () => (s = (s * 16807) % 2147483647) / 2147483647; if (on) try { localStorage.setItem('botc_theme', 'dark'); } catch { /* no storage */ } }, { on: dark, rules: wiki.rules });
    // Anything off this machine fails at once instead of hanging.
    await context.route(u => u.hostname !== 'localhost', r => r.abort());
    const page = await context.newPage();
    page.problems = []; page.threw = 0;
    const loading = new Set(); let last = Date.now();
    const local = r => r.url().startsWith(wiki.origin);
    const done = r => { if (loading.delete(r)) last = Date.now(); };
    page.on('request', r => {
      if (r.isNavigationRequest() && r.frame() === page.mainFrame()) loading.clear();   // what the last page was asking for
      if (local(r)) { loading.add(r); last = Date.now(); }
    });
    page.on('requestfinished', done); page.on('requestfailed', done);
    page.on('response', r => {
      if (r.status() >= 400) done(r.request());   // a page that gives up on an answer never reads it to the end
      if (r.status() >= 400 && local(r.request()) && r.url() !== page.url()) page.problems.push(r.status() + ' ' + r.url().slice(wiki.origin.length));
    });
    page.on('pageerror', e => { page.threw++; page.problems.push('threw: ' + e.message.split('\n')[0]); });
    page.settled = async (quiet = 150, most = 6000) => {
      const until = Date.now() + most;
      while (Date.now() < until && (loading.size || Date.now() - last < quiet)) await new Promise(r => setTimeout(r, 25));
      if (loading.size) page.problems.push('still loading after ' + most / 1000 + ' s: ' + [...loading].slice(0, 3).map(r => r.url().slice(wiki.origin.length)).join(' '));
      await page.evaluate(() => Promise.race([document.fonts.ready, new Promise(r => setTimeout(r, 2000))]).then(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))));
    };
    const answer = await page.goto(wiki.origin + path, { waitUntil: 'load', timeout: 20000 });
    page.status = answer ? answer.status() : 0;
    await page.addStyleTag({ content: STILL });
    await page.settled();
    return page;
  }
  return { browser, open };
}

/* ---- the command ---- */
async function main(argv) {
  const flag = name => { const i = argv.indexOf('--' + name); if (i < 0) return false; argv.splice(i, 1); return true; };
  const value = (name, otherwise) => { const i = argv.indexOf('--' + name); return i < 0 ? otherwise : argv.splice(i, 2)[1]; };
  const out = resolve(value('out', resolve(root, '.build/shots'))), as = value('as', ''), run = value('run', ''), port = value('serve', '');
  const dark = flag('dark'), full = flag('full'), phone = flag('phone'), desktop = flag('desktop');
  const unknown = argv.filter(a => a.startsWith('--'));
  if (unknown.length || (as && !['member', 'admin'].includes(as)) || (!run && !port && !argv.length)) {
    console.error((unknown.length ? 'Unknown: ' + unknown.join(' ') + '\n' : '') + (await readFile(fileURLToPath(import.meta.url), 'utf8')).split('*/')[0].slice(3)); return 2;
  }
  const began = Date.now(), wiki = await startWiki(Number(port) || 0);
  if (port) { console.log('The wiki is at ' + wiki.origin + ' (cookie botc_session=admin or member signs in). Ctrl+C stops it.'); return new Promise(() => {}); }
  await mkdir(out, { recursive: true });
  const { browser, open } = await startBrowser(wiki);
  const shot = async (page, name, options = {}) => { const path = resolve(out, name + '.png'); await page.screenshot({ path, fullPage: full, ...options }); return path; };
  let bad = 0;
  try {
    if (run) { await (await import(pathToFileURL(resolve(run)).href)).default({ open, shot, origin: wiki.origin, wiki, browser }); return 0; }
    const paths = argv.flatMap(p => p === 'all' ? PAGES : [p]).map(p => p.replace('{collection}', wiki.slugs.collection));
    const jobs = paths.flatMap(path => [...(phone || !desktop ? [true] : []), ...(desktop || !phone ? [false] : [])].map(small => ({ path, small })));
    const pictures = [], queue = jobs.map((job, i) => ({ ...job, i }));
    await Promise.all(Array.from({ length: Math.min(5, jobs.length) }, async () => {
      for (let job = queue.shift(); job; job = queue.shift()) {
        const name = (job.path.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '') || 'home') + (job.small ? '-phone' : '-desktop') + (dark ? '-dark' : '');
        try {
          const page = await open(job.path, { phone: job.small, dark, as });
          const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
          if (wide > 1) page.problems.push(wide + 'px wider than the screen');
          pictures[job.i] = { name, path: await shot(page, name) };
          if (page.threw || page.status >= 500) bad++;
          console.log((page.threw || page.status >= 500 ? 'FAIL ' : 'ok   ') + name + (page.status === 200 ? '' : '  ' + page.status) + [...new Set(page.problems)].slice(0, 5).map(p => '\n       ' + p).join(''));
          await page.context().close();
        } catch (e) { bad++; console.log('FAIL ' + name + '\n       ' + String(e.message).split('\n')[0]); }
      }
    }));
    const made = pictures.filter(Boolean);
    if (made.length > 1) {
      const sheet = await browser.newPage({ viewport: { width: 1600, height: 900 } });
      const cells = await Promise.all(made.map(async p => '<figure><img src="data:image/png;base64,' + (await readFile(p.path)).toString('base64') + '"><figcaption>' + p.name + '</figcaption></figure>'));
      await sheet.setContent('<style>body{margin:8px;display:grid;grid-template-columns:repeat(' + Math.min(8, made.length) + ',1fr);gap:8px;font:12px sans-serif}figure{margin:0}img{width:100%;max-height:420px;object-fit:cover;object-position:top;border:1px solid #999}</style>' + cells.join(''));
      await sheet.screenshot({ path: resolve(out, 'sheet.png'), fullPage: true });
    }
    console.log(made.length + ' pictures in ' + out + (made.length > 1 ? ' (all of them on sheet.png)' : '') + ', ' + ((Date.now() - began) / 1000).toFixed(1) + ' s');
  } finally { await browser.close(); await wiki.stop(); }
  return bad ? 1 : 0;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exit(await main(process.argv.slice(2)));
