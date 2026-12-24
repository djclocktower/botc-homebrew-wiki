import { DatabaseSync } from 'node:sqlite';
import { readFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import vm from 'node:vm';
const root = process.env.BOTC_TEST_ROOT || fileURLToPath(new URL('../../', import.meta.url));
const read = path => readFile(resolve(root, path), 'utf8');
// worker/argon2.js imports its WebAssembly the way Cloudflare does (a `.wasm`
// import IS a WebAssembly.Module there); Node has no such rule, so those two
// imports are rewritten into compiled modules and the file is loaded from a
// data: URL like the Worker itself.
async function argon2ModuleUrl() {
  const dir = resolve(root, 'worker');
  const src = "import { readFileSync } from 'node:fs';\n" + (await read('worker/argon2.js'))
    .replace(/import (\w+) from (['"])(\.\/[^'"]+\.wasm)\2;/g,
      (_, name, quote, path) => `const ${name} = new WebAssembly.Module(readFileSync(${JSON.stringify(resolve(dir, path))}));`)
    .replace(/from (['"])(\.\.?\/[^'"]+)\1/g,
      (_, quote, path) => 'from ' + JSON.stringify(pathToFileURL(resolve(dir, path)).href));
  return 'data:text/javascript;base64,' + Buffer.from(src).toString('base64');
}

// Two limits D1 has and node:sqlite does not: 100 bound values in one
// statement (below), and 50 bytes in a LIKE pattern, wherever the pattern
// came from. Past either it fails the query.
function d1Like(refused) {
  return (pattern, text, escape) => {
    if (pattern == null || text == null) return null;
    pattern = String(pattern);
    if (Buffer.byteLength(pattern) > 50) {
      refused.push('LIKE or GLOB pattern too complex: ' + pattern.slice(0, 80));
      throw new Error('D1_ERROR: LIKE or GLOB pattern too complex');
    }
    let re = '';
    for (let i = 0; i < pattern.length; i++) {
      const c = pattern[i];
      if (escape && c === escape) re += (pattern[++i] || '').replace(/[^\w]/g, '\\$&');
      else re += c === '%' ? '[^]*' : c === '_' ? '[^]' : c.replace(/[^\w]/g, '\\$&');
    }
    return new RegExp('^' + re + '$', 'i').test(String(text)) ? 1 : 0;
  };
}

// The Worker, compiled once per process as a function of its imports. Each
// fixture calls it, so module state is fresh every time while V8 keeps the
// compiled code: importing this 1.2 MB file anew for every fixture was most of
// the suite's running time. Its imports are one per line and `export default`
// is its only export; anything else is refused rather than half rewritten.
let compiled = null;
async function compileWorker() {
  const argon2Url = await argon2ModuleUrl();
  const href = path => path === './argon2.js' ? argon2Url : pathToFileURL(resolve(root, 'worker', path)).href;
  const names = [], values = [], urls = [];
  let source = (await read('worker/worker.js')).replace(
    /^import (?:([\w$]+)(?:, )?)?(?:\{([^}\n]*)\})? from (['"])([^'"\n]+)\3;.*$/gm,
    (_, whole, parts, quote, path) => {
      const at = urls.push(href(path)) - 1;
      if (whole) { names.push(whole); values.push([at, 'default']); }
      for (const part of (parts || '').split(',').map(x => x.trim()).filter(Boolean)) {
        const [from, to = from] = part.split(/\s+as\s+/);
        names.push(to); values.push([at, from]);
      }
      return '';   // the line stays, so a stack trace has worker.js's own numbers
    }
  ).replace(/\bimport\((['"])(\.\.?\/[^'"]+)\1\)/g, (_, quote, path) => 'import(' + JSON.stringify(href(path)) + ')')
    .replace(/^export default /m, 'const workerDefault = ');
  const left = source.match(/^(?:import|export)\b(?!\().*$/m);
  if (left) throw new Error('worker-fixture.mjs cannot load this line of worker.js: ' + left[0]);
  // Handing these out from inside avoids changing the production module API.
  source = "'use strict';" + source + `\nreturn { default: workerDefault, hooks: {
    contentVersion, bumpContentVersion, cachedFeedBody, renderCharacterPage,
    applyCollectionAppearsIn, charsBySlug, ensurePagesTable, uploadSlotDenied,
    serveMedia, serveThumb, serveR2Image, ssrRoute, logActivity, app,
    shareRead: typeof shareRead === 'function' ? shareRead : null,
    pendingReads: typeof shareRead === 'function' ? { version: _contentVersionPending, schema: _schemaPending, collections: _pubCollPending } : null,
    hashPassword, verifyPassword, wrapLegacyPasswords, runBackup, readBackupTable,
    appearsInHref: typeof appearsInHref === 'function' ? appearsInHref : null
  } };`;
  const modules = await Promise.all(urls.map(url => import(url)));
  const run = vm.compileFunction(source, names, {
    filename: resolve(root, 'worker/worker.js'),
    importModuleDynamically: vm.constants.USE_MAIN_CONTEXT_DEFAULT_LOADER
  });
  const args = values.map(([at, name]) => {
    if (!(name in modules[at])) throw new Error('worker.js imports ' + name + ', which ' + urls[at].slice(0, 200) + ' does not export');
    return modules[at][name];
  });
  return () => run(...args);
}

export async function fixture() {
  const worker = (await (compiled ??= compileWorker()))();
  const db = new DatabaseSync(':memory:');
  db.exec(await read('migration/schema.sql'));
  db.exec("ALTER TABLE characters ADD COLUMN url_slug TEXT; INSERT OR REPLACE INTO settings(key,value) VALUES('content_version','7')");
  const calls = [], background = [], cache = new Map();
  const state = { intercept: null, sessions: new Map(), d1Refused: [] };
  db.function('like', { varargs: true, deterministic: true }, d1Like(state.d1Refused));
  const env = {
    DB: {
      prepare(sql) {
        const statement = {
          sql, values: [],
          bind(...values) { this.values = values; return this; },
          async execute(kind) {
            calls.push({ sql, kind });
            if (this.values.length > 100) {
              state.d1Refused.push('too many SQL variables: ' + sql.trim().replace(/\s+/g, ' ').slice(0, 120));
              throw new Error('D1_ERROR: too many SQL variables');
            }
            const native = db.prepare(sql);
            // A write reports through `meta` on D1, which is what the Worker
            // reads to count the rows an UPDATE actually touched; node:sqlite
            // returns the counts bare, so both shapes are handed back.
            const written = kind === 'run' ? native.run(...this.values) : null;
            const value = kind === 'all' ? { results: native.all(...this.values) }
              : kind === 'first' ? native.get(...this.values) || null
              : { ...written, meta: { changes: Number(written.changes) || 0, last_row_id: Number(written.lastInsertRowid) || 0 } };
            return state.intercept ? state.intercept({ sql, kind, value }) : value;
          },
          all() { return this.execute('all'); },
          first() { return this.execute('first'); },
          run() { return this.execute('run'); }
        };
        return statement;
      },
      // D1's batch runs each statement and returns every result.
      async batch(statements) {
        const out = [];
        for (const st of statements) out.push(await (/^\s*(select|with)\b/i.test(st.sql) ? st.all() : st.run()));
        return out;
      }
    },
    SESSIONS: { async get(key) { return state.sessions.has(key) ? JSON.stringify(state.sessions.get(key)) : null; } },
    ASSETS: { async fetch(request) {
      const path = new URL(request.url).pathname.slice(1);
      try { return new Response(await read(path)); }
      catch {
        // Clean URLs (/team serves team.html), as Cloudflare's assets do.
        try { if (path && !/\.\w+$/.test(path)) return new Response(await read(path + '.html')); } catch { /* 404 below */ }
        return new Response('Not found', { status: 404 });
      }
    } }
  };
  globalThis.caches = { default: {
    async match(request) { return cache.get(request.url)?.clone(); },
    async put(request, response) { cache.set(request.url, response.clone()); }
  } };
  const ctx = { waitUntil(promise) { background.push(promise); } };
  function insert(table, slug, data, status = 'published') {
    const nameCol = table === 'collections' ? 'display_name' : 'name';
    const teamCol = table === 'characters' ? ',team,url_slug' : '';
    const teamValues = table === 'characters' ? ',?,?' : '';
    const values = [slug, data.name || data.displayName || slug, JSON.stringify(data), status, '2026-09-09 00:00:00'];
    if (table === 'characters') values.push(data.team || 'townsfolk', 'test-set/' + slug);
    db.prepare(`INSERT INTO ${table}(slug,${nameCol},data,status,updated_at${teamCol}) VALUES(?,?,?,?,?${teamValues})`).run(...values);
  }
  return { ...worker, env, ctx, db, calls, state, insert, cache, background,
    // The router itself, under the top-level safety net, so a test can see
    // the error a route throws. `safeRequest` goes through the net, as a
    // reader's request does.
    request(path, options) { return worker.hooks.app.fetch(new Request('https://botchomebrew.wiki' + path, options), env, ctx); },
    safeRequest(path, options) { return worker.default.fetch(new Request('https://botchomebrew.wiki' + path, options), env, ctx); },
    // Let what the routes left running (ctx.waitUntil) finish.
    async settle() { while (background.length) await Promise.allSettled(background.splice(0)); },
    async finish() {
      await Promise.all(background);
      db.close();
      // The Worker catches a good many failed queries, so a refusal is
      // reported here as well as thrown.
      if (state.d1Refused.length) throw new Error('D1 would refuse:\n' + state.d1Refused.join('\n'));
    }
  };
}

