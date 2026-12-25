import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';

/* The Token Tool's engine is ~13 MB. Started beside the character list it
   takes the list's share of a slow line, so it waits for the list. */
const src = await readFile(new URL('../../assets/token-tool.js', import.meta.url), 'utf8');
function slice(from, to) {
  const a = src.indexOf(from), b = src.indexOf(to, a);
  assert.ok(a >= 0 && b > a, from);
  return src.slice(a, b);
}
const settle = () => new Promise(r => setImmediate(r));

// The engine block and the start of the init, run with a character list the
// test settles, a Cache Storage it fills and a clock it moves.
function open({ kept = false, caches = 'on' } = {}) {
  const posted = [], timers = [];
  const box = vm.createContext({
    ROOT: 'https://x/', posted, timers,
    Worker: function () { this.postMessage = m => posted.push(m); },
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    clearTimeout: () => {}, showLoad: () => {}
  });
  box.window = box;
  if (caches !== 'none') {
    box.caches = { match: async url => {
      if (caches === 'refused') throw new Error('SecurityError');
      return kept && url === 'https://x/assets/pyodide/pyodide.asm.wasm' ? {} : undefined;
    } };
  }
  box.list = new Promise((res, rej) => { box.arrive = res; box.fail = rej; });
  box.loadData = () => box.list;
  vm.runInContext(slice('  var ROOT', '  var SET_KEY').replace(/new URL.*;/, '"https://x/";') +
    slice('  /* ---- engine (Web Worker)', '  var pyReady') +
    slice("  showLoad('Loading…');", '  Promise.all([dataLoad'), box);
  box.inits = () => posted.filter(m => m.type === 'init').length;
  return box;
}

test('the engine waits for the character list, and starts once', async () => {
  const t = open();
  await settle();
  assert.equal(t.inits(), 0);
  t.arrive([]);
  await settle();
  assert.equal(t.inits(), 1);
  t.timers.forEach(x => x.fn());
  assert.equal(t.inits(), 1);
});

test('a character list that fails still starts the engine', async () => {
  const t = open();
  t.fail(new Error('HTTP 503'));
  await settle();
  assert.equal(t.inits(), 1);
});

test('a character list that never answers holds the engine 15 seconds at most', async () => {
  for (const caches of ['on', 'none', 'refused']) {
    const t = open({ caches });
    await settle();
    assert.equal(t.inits(), 0, caches);
    assert.ok(t.timers.some(x => x.ms <= 15000), caches);
    t.timers.forEach(x => x.fn());
    assert.equal(t.inits(), 1, caches);
  }
});

test('an engine this browser already keeps starts at once', async () => {
  const t = open({ kept: true });
  await settle();
  assert.equal(t.inits(), 1);
});
