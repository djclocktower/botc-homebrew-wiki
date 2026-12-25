// The scan behind /text-editor: files are asked for a few at a time, and the
// list must not depend on the order they arrive in.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';

const root = new URL('../../', import.meta.url);
const src = await readFile(new URL('assets/text-scan.js', root), 'utf8');

/* Just enough of a parsed page for scanHTML() and discover(). */
class DOMParser {
  parseFromString(html) {
    const attr = (tag, name) => (tag.match(new RegExp('\\s' + name + '="([^"]*)"')) || [])[1];
    const tags = re => (html.match(re) || []).map(t => ({ textContent: '', getAttribute: n => attr(t, n) ?? null }));
    const inline = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => ({ textContent: m[1] }));
    const words = html.replace(/<(script|style|title)\b[\s\S]*?<\/\1>/g, '').split(/<[^>]*>/);
    const title = html.match(/<title>([^<]*)/);
    return {
      body: { querySelectorAll: () => [] },
      querySelector: s => (s === 'title' && title ? { textContent: title[1] } : null),
      querySelectorAll: s => s === 'a[href]' ? tags(/<a\s[^>]*href="[^>]*>/g)
        : s === 'script[src]' ? tags(/<script\s[^>]*src="[^>]*>/g) : inline,
      createTreeWalker: () => { let i = 0; return { nextNode: () => i < words.length ? { nodeType: 3, nodeValue: words[i++] } : null }; }
    };
  }
}

/* One scan. Requests pile up and are answered one per turn, `pick` choosing
   which of the waiting ones comes back next. */
async function scan(serve, pick, opts) {
  const waiting = [], log = { urls: [], caches: new Set(), priorities: new Set(), most: 0 };
  const fetch = (url, init) => new Promise((resolve, reject) => {
    log.urls.push(url); log.caches.add(init.cache); log.priorities.add(init.priority);
    waiting.push({ url, resolve, reject });
    log.most = Math.max(log.most, waiting.length);
  });
  const window = {};
  vm.runInContext(src, vm.createContext({ window, DOMParser, NodeFilter: { SHOW_TEXT: 4 }, fetch, setTimeout, console }));
  let out, over = false;
  const done = window.TextScan.scan(opts).then(r => { out = r; }).finally(() => { over = true; });
  done.catch(() => {});
  while (!over) {
    // Let the scan ask for all it wants before anything is answered.
    for (let i = 0; i < 3; i++) await new Promise(r => setTimeout(r, 0));
    if (!waiting.length) { await new Promise(r => setTimeout(r, 1)); continue; }
    const [one] = waiting.splice(pick(waiting.length), 1);
    try {
      const text = await serve(one.url);
      one.resolve({ ok: text != null, text: async () => text });
    } catch (e) { one.reject(e); }
  }
  await done;
  return { out: JSON.parse(JSON.stringify(out)), log };
}

// Plain yes or no: a diff of 7,000 entries takes longer than the test.
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const first = () => 0;
const last = n => n - 1;
function shuffled(seed) {
  return n => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return (seed >> 8) % n; };
}

/* The wiki's own files, as the site serves them. */
const kept = new Map();
async function ours(url) {
  if (!kept.has(url)) {
    const path = url === '/' ? 'index.html' : url.slice(1) + (url.startsWith('/assets/') ? '' : '.html');
    kept.set(url, await readFile(new URL(path, root), 'utf8').catch(() => null));
  }
  return kept.get(url);
}

test('the catalogue is the same whatever order the files arrive in', async () => {
  const inOrder = await scan(ours, first);
  assert.ok(inOrder.out.entries.length > 4000 && inOrder.out.files.length > 100, 'the real site was read');
  for (const [name, pick] of [['newest first', last], ['shuffled', shuffled(7)], ['shuffled again', shuffled(99)]]) {
    const other = await scan(ours, pick);
    assert.ok(same(other.out, inOrder.out), name);
  }
  assert.ok(same((await scan(ours, shuffled(3), { quiet: true })).out, inOrder.out), 'quiet');
});

test('a few files at a time, each once, checked with the server but not downloaded again', async () => {
  const loud = (await scan(ours, first)).log;
  assert.ok(loud.most > 4 && loud.most <= 12, `${loud.most} at once`);
  assert.deepEqual([...loud.caches], ['no-cache']);
  assert.equal(new Set(loud.urls).size, loud.urls.length);

  // Live editing reads behind the page somebody is on.
  const quiet = (await scan(ours, first, { quiet: true })).log;
  assert.ok(quiet.most <= 3, `${quiet.most} at once`);
  assert.deepEqual([...quiet.priorities], ['low']);
  const live = await readFile(new URL('assets/text-live.js', root), 'utf8');
  assert.match(live, /TS\.scan\(\{\s*quiet: true/);
});

test('late pages, files that fail and the page limit are handled in list order', async () => {
  const site = {
    '/': '<p>Home words</p><a href="/found-by-home">x</a>',
    '/tools': '<a href="/found-by-tools">x</a><script src="assets/found.js"></script>',
    '/found-by-home': '<p>Shared words here</p>', '/found-by-tools': '<p>Shared words here</p>',
    '/assets/found.js': "import { a } from './more.js'; say('Words from found');",
    '/assets/more.js': "say('Words from more');"
  };
  const serve = async url => { if (url === '/tags') throw new Error('offline'); return site[url] ?? null; };
  const want = await scan(serve, first);
  assert.deepEqual(want.out.files, ['/', '/found-by-home', '/found-by-tools', '/tools', 'assets/found.js', 'assets/more.js']);
  assert.ok(want.out.skipped.includes('/tags') && want.out.skipped.includes('assets/site.js'));
  assert.deepEqual(want.out.entries.map(e => [e.text, e.scope]), [
    ['Home words', '/'], ['x', '*'], ['Shared words here', '*'], ['Words from found', '*'], ['Words from more', '*']
  ]);
  for (const pick of [last, shuffled(5), shuffled(41)]) assert.deepEqual((await scan(serve, pick)).out, want.out);

  const few = await scan(serve, last, { maxPages: 5 });
  assert.equal(few.log.urls.filter(u => !u.startsWith('/assets/')).length, 5);
});

test('new wording shows on the next scan', async () => {
  let word = 'Old wording';
  const serve = async url => (url === '/tools' ? `<p>${word}</p>` : null);
  assert.deepEqual((await scan(serve, last)).out.entries.map(e => e.text), ['Old wording']);
  word = 'New wording';
  assert.deepEqual((await scan(serve, last)).out.entries.map(e => e.text), ['New wording']);
});
