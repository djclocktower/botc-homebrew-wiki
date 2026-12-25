import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { inflateRawSync } from 'node:zlib';

/* The Token Tool's Python comes compiled (migration/make-token-engine.mjs):
   from source, every visit compiled 780 files again. */
const root = fileURLToPath(new URL('../../', import.meta.url));
const dir = root + 'assets/pyodide/';
const src = readFileSync(root + 'assets/token-worker.js', 'utf8');
const compiled = (src.match(/var COMPILED = '([^']*)';/) || [])[1];
const lockOf = d => JSON.parse(readFileSync(dir + d + 'pyodide-lock.json'));

function unzip(file) {
  const b = readFileSync(file), out = new Map();
  let end = b.length - 22;
  while (b.readUInt32LE(end) !== 0x06054b50) end--;
  for (let at = b.readUInt32LE(end + 16), n = b.readUInt16LE(end + 10); n--;) {
    const size = b.readUInt32LE(at + 20), len = b.readUInt16LE(at + 28), local = b.readUInt32LE(at + 42);
    const name = b.toString('utf8', at + 46, at + 46 + len);
    const from = local + 30 + b.readUInt16LE(local + 26) + b.readUInt16LE(local + 28);
    const body = b.subarray(from, from + size);
    if (!name.endsWith('/')) out.set(name, b.readUInt16LE(at + 10) ? inflateRawSync(body) : body);
    at += 46 + len + b.readUInt16LE(at + 30) + b.readUInt16LE(at + 32);
  }
  return out;
}

test('nothing is left out of the compiled engine, and none of it is source', () => {
  assert.ok(compiled && existsSync(dir + compiled), 'token-worker.js points at a committed folder');
  const was = lockOf(''), now = lockOf(compiled);
  const files = [['python_stdlib.zip', compiled + 'python_stdlib.zip'],
    ...['numpy', 'pillow'].map(n => [was.packages[n].file_name, now.packages[n].file_name])];
  let count = 0;
  for (const [a, b] of files) {
    const before = unzip(dir + a), after = unzip(dir + b);
    assert.equal(after.size, before.size, b);
    for (const [name, body] of before) {
      const got = after.get(name.replace(/\.py$/, '.pyc'));
      assert.ok(got, name);
      if (!name.endsWith('.py')) { assert.ok(got.equals(body), name); continue; }
      count++;
      assert.equal(got.readUInt32LE(0), 0x0a0d0dcb, name + ' is for Python 3.12');
      assert.equal(got.readUInt32LE(4), 1, name + ' never looks for its source');
    }
  }
  assert.ok(count > 700, String(count));
  for (const n of ['numpy', 'pillow']) {
    assert.equal(createHash('sha256').update(readFileSync(dir + now.packages[n].file_name)).digest('hex'), now.packages[n].sha256);
  }
});

test('the committed engine is what the generator makes', async () => {
  await promisify(execFile)(process.execPath, [root + 'migration/make-token-engine.mjs', '--check']);
});

// token-worker.js run with a network, a Cache Storage and a Pyodide of ours.
function boot({ start = async () => {}, kept = {}, webCache = [], net = () => true } = {}) {
  const box = { asked: [], cacheOnly: [], posted: [], starts: [], taken: [], kept: new Map(Object.entries(kept)) };
  const path = u => String(u).replace('https://x/assets/', '');
  const lock = JSON.stringify({ packages: { numpy: { file_name: 'N.whl', sha256: '00' }, pillow: { file_name: 'P.whl', sha256: '00' } } });
  const answer = p => new Response(p.includes('manifest.json') ? '{"v":"1","files":["web_render.py"]}' :
    p.endsWith('lock.json') ? lock.replace(/"([NP])\.whl/g, '"' + p.replace('pyodide-lock.json', '$1.whl').replace('pyodide/', '')) : 'net ' + p);
  const cache = {
    match: async k => box.kept.has(path(k)) ? new Response(box.kept.get(path(k))) : undefined,
    put: async (k, r) => { box.kept.set(path(k), await r.text()); },
    keys: async () => [...box.kept.keys()].map(k => ({ url: 'https://x/assets/' + k })),
    delete: async r => box.kept.delete(path(r.url))
  };
  const ctx = vm.createContext({
    URL, Request, Response, console: { error() {}, warn() {} }, setTimeout, btoa, atob, WebAssembly: {},
    location: { href: 'https://x/assets/token-worker.js', origin: 'https://x' },
    caches: { open: async () => cache },
    fetch: async (u, init = {}) => {
      const p = path(u);
      if (init.cache === 'only-if-cached') {
        box.cacheOnly.push(p);
        if (!webCache.includes(p)) throw new TypeError('Failed to fetch');
        return new Response('web cache ' + p);
      }
      box.asked.push(p);
      if (!net(p, box.asked.filter(x => x === p).length)) throw new TypeError('Failed to fetch');
      return answer(p);
    },
    postMessage: m => box.posted.push(m),
    addEventListener: (type, fn) => { box.unhandled = fn; },
    importScripts: () => {
      ctx.loadPyodide = async opts => {
        const get = async u => { const r = await ctx.fetch(new URL(u)); const t = await r.text(); box.taken.push(t); return r; };
        const d = path(opts.stdLibURL).replace(/^pyodide\/|python_stdlib.zip/g, '');
        box.starts.push(d);
        box.askedAtStart = box.askedAtStart || [...box.asked];
        await start(d, box);
        await get(opts.indexURL + 'pyodide.asm.wasm');
        await get(opts.stdLibURL);
        const l = await (await ctx.fetch(opts.lockFileURL)).json();
        const py = { loadedPackages: {}, FS: { mkdir() {}, writeFile() {} }, runPython() {},
          loadPackage: async names => { for (const n of names) { await get(opts.indexURL + l.packages[n].file_name); py.loadedPackages[n] = 1; } } };
        return py;
      };
    }
  });
  ctx.self = ctx;
  vm.runInContext(src, ctx);
  return new Promise(res => {
    const done = () => setTimeout(() => res(box), 20);      // the clean-up runs behind it
    ctx.postMessage = m => { box.posted.push(m); if (m.state === 'ready' || m.state === 'error') done(); };
    ctx.onmessage({ data: { type: 'init', index: 'https://x/assets/pyodide/', tokBase: 'https://x/assets/tokens/' } });
  });
}
const last = box => box.posted.filter(m => m.type === 'status').at(-1);
const engine = d => ['python_stdlib.zip', 'pyodide-lock.json', 'N.whl', 'P.whl'].map(f => 'pyodide/' + d + f);

test('the engine is asked for at once, and once', async () => {
  let atWheels;
  const box = await boot({ start: async (d, b) => { await new Promise(r => setTimeout(r, 20)); atWheels = [...b.asked]; } });
  assert.equal(last(box).state, 'ready');
  assert.deepEqual(box.starts, [compiled]);
  for (const f of ['pyodide/pyodide.asm.wasm', ...engine(compiled)]) {
    assert.ok(atWheels.includes(f), f + ' was asked for before Python started');
    assert.equal(box.asked.filter(x => x === f).length, 1, f);
  }
});

test('a compiled engine that will not start is replaced by the untouched one', async () => {
  for (const start of [
    async d => { if (d) throw new Error('bad marshal data'); },
    (d, b) => d && new Promise(() => { b.unhandled({ reason: new Error('exit(1)') }); })     // Pyodide's own way of failing
  ]) {
    const box = await boot({ start });
    assert.equal(last(box).state, 'ready');
    assert.deepEqual(box.starts, [compiled, '']);
    for (const f of engine('')) assert.ok(box.asked.includes(f), f);
  }
  const gone = await boot({ start: async () => { throw new Error('broken'); } });
  assert.equal(last(gone).state, 'error');
  assert.equal(last(gone).message, 'broken');
});

test('one lost download is asked for again', async () => {
  for (const f of ['pyodide/pyodide.asm.wasm', ...engine(compiled)]) {
    const box = await boot({ net: (p, n) => p !== f || n > 1 });
    assert.equal(last(box).state, 'ready', f);
    assert.deepEqual(box.starts, [compiled], f);
  }
});

test('the WebAssembly comes from the web cache, else the kept copy, never the network', async () => {
  const wasm = 'pyodide/pyodide.asm.wasm', kept = { [wasm]: 'kept' };
  const both = await boot({ kept, webCache: [wasm] });
  assert.equal(both.taken[0], 'web cache ' + wasm);
  const one = await boot({ kept });
  assert.equal(one.taken[0], 'kept');
  for (const b of [both, one]) { assert.deepEqual(b.cacheOnly, [wasm]); assert.ok(!b.asked.includes(wasm)); }
});

test('what the compiled engine replaced is dropped, but only once it works', async () => {
  const kept = { 'pyodide/pyodide.asm.wasm': 'w', 'pyodide/python_stdlib.zip': 'old', 'pyodide/N.whl': 'old', 'pyodide/compiled-older/N.whl': 'old' };
  const box = await boot({ kept });
  assert.deepEqual([...box.kept.keys()].filter(k => k.startsWith('pyodide/')).sort(), ['pyodide/pyodide.asm.wasm', ...engine(compiled)].sort());
  const fell = await boot({ kept, start: async d => { if (d) throw new Error('no'); } });
  assert.equal(fell.taken.includes('old'), true);
  assert.equal(fell.kept.get('pyodide/python_stdlib.zip'), 'old');
});
