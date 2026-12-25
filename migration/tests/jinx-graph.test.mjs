import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';

const { layoutEngine, findLayout, mountJinxGraph } = createRequire(import.meta.url)('../../assets/jinx-graph.js');

/* The map as it was first written: two plain loops over every pair, in order.
   This is the map people remember. assets/jinx-graph.js may work it out any
   way it likes, as long as the numbers are these, to the last bit. */
function plainLayout({ seeds, r, links: pairs }) {
  const nodes = seeds.map((h, i) => {
    const ang = (h % 3600) / 3600 * Math.PI * 2, rad = 60 + ((h >> 12) % 1000) / 1000 * 340;
    return { x: Math.cos(ang) * rad, y: Math.sin(ang) * rad, vx: 0, vy: 0, r: r[i] };
  });
  const links = [];
  for (let i = 0; i < pairs.length; i += 2) links.push({ a: nodes[pairs[i]], b: nodes[pairs[i + 1]] });
  const ticks = nodes.length > 150 ? Math.max(180, Math.round(560 * Math.pow(150 / nodes.length, 1.5))) : 560;
  for (let k = 0; k < ticks; k++) {
    const cool = Math.max(1 - k / ticks, 0.03);
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      for (let j = i + 1; j < nodes.length; j++) {
        const m = nodes[j];
        let dx = m.x - n.x, dy = m.y - n.y, d2 = dx * dx + dy * dy;
        if (d2 > 1440000) continue;
        if (d2 < 1) { dx = ((i * 7 + j) % 13) - 6; dy = ((i * 5 + j) % 11) - 5; d2 = dx * dx + dy * dy || 1; }
        const len = Math.sqrt(d2), force = Math.min(26000 / d2, 58), ux = dx / len, uy = dy / len;
        n.vx -= ux * force; n.vy -= uy * force;
        m.vx += ux * force; m.vy += uy * force;
      }
    }
    for (const l of links) {
      const dx = l.b.x - l.a.x, dy = l.b.y - l.a.y, len = Math.sqrt(dx * dx + dy * dy) || 0.01;
      const force = Math.min((len - (175 + l.a.r + l.b.r)) * 0.09, 12);
      const sx = (dx / len) * force, sy = (dy / len) * force;
      l.a.vx += sx; l.a.vy += sy; l.b.vx -= sx; l.b.vy -= sy;
    }
    for (const n of nodes) {
      n.vx -= n.x * 0.022; n.vy -= n.y * 0.022;
      n.x += n.vx * cool; n.y += n.vy * cool;
      n.vx *= 0.72; n.vy *= 0.72;
    }
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      for (let j = i + 1; j < nodes.length; j++) {
        const m = nodes[j], want = n.r + m.r + 52;
        const dx = m.x - n.x, dy = m.y - n.y, d2 = dx * dx + dy * dy;
        if (d2 >= want * want || d2 === 0) continue;
        const len = Math.sqrt(d2) || 0.01, push = (want - len) / 2, ux = dx / len, uy = dy / len;
        n.x -= ux * push; n.y -= uy * push;
        m.x += ux * push; m.y += uy * push;
      }
    }
  }
  return nodes.flatMap(n => [n.x, n.y]);
}

// Made-up wikis, the same ones every run: some with one busy character, some
// with characters that start on the very same spot.
let state = 7;
const random = () => (state = (state * 48271) % 2147483647) / 2147483647;
function wiki(count, lines, hub) {
  const seeds = [], deg = Array(count).fill(0), links = [];
  for (let i = 0; i < count; i++) seeds.push(i && random() < 0.1 ? seeds[Math.floor(random() * i)] : Math.floor(random() * 4294967296));
  for (let i = 0; i < lines; i++) {
    const a = Math.floor(random() * (hub ? 2 : count)), b = Math.floor(random() * count);
    if (a !== b) { links.push(a, b); deg[a]++; deg[b]++; }
  }
  return { seeds, r: deg.map(d => 11 + Math.sqrt(d) * 3.4), links };
}
const wikis = [wiki(1, 0), wiki(2, 1), wiki(30, 40), wiki(120, 300, true), wiki(260, 700)];

test('the jinx map is the same map, to the last bit', () => {
  for (const input of wikis) assert.deepEqual(Array.from(layoutEngine(input)(Infinity)), plainLayout(input), input.seeds.length + ' characters');
});

test('the layout can stop at any moment and carry on, and needs nothing from around it', () => {
  // A worker is given this function's source text and nothing else.
  const alone = new Function('return ' + layoutEngine)();
  const input = wikis[3], run = alone(input);
  let turns = 1, out;
  while (!(out = run(performance.now() + 0.2))) turns++;
  assert.ok(turns > 5, 'it gave the page back ' + turns + ' times');
  assert.deepEqual(Array.from(out), plainLayout(input));
});

test('a layout is remembered, and a changed or damaged one is worked out again', async t => {
  const box = {}, saved = {};
  let started = 0, answer = null;
  const fakes = {
    localStorage: { getItem: k => box[k] ?? null, setItem(k, v) { box[k] = v; } },
    requestAnimationFrame: f => setTimeout(f, 0),
    Worker: class {
      constructor() { started++; }
      postMessage(input) { setTimeout(() => this.onmessage({ data: answer || layoutEngine(input)(Infinity) }), 0); }
      terminate() {}
    }
  };
  for (const k in fakes) { saved[k] = Object.getOwnPropertyDescriptor(globalThis, k); Object.defineProperty(globalThis, k, { value: fakes[k], configurable: true, writable: true }); }
  t.after(() => { for (const k in saved) if (saved[k]) Object.defineProperty(globalThis, k, saved[k]); else delete globalThis[k]; });
  const find = input => new Promise(done => findLayout(input, pos => done(Array.from(pos))));

  const input = wikis[2], right = plainLayout(input);
  assert.deepEqual(await find(input), right);
  await new Promise(r => setTimeout(r, 5));
  assert.equal(started, 1);
  assert.deepEqual(await find(input), right);
  assert.equal(started, 1, 'the second visit works nothing out');

  // One line more: the old map must not be used.
  const more = { ...input, links: input.links.concat(0, 1) };
  assert.deepEqual(await find(more), plainLayout(more));
  assert.equal(started, 2);
  assert.equal(Object.keys(box).length, 1, 'only the latest map is kept');

  await new Promise(r => setTimeout(r, 5));
  const key = Object.keys(box)[0], good = box[key];
  for (const spoil of [() => '{{{', () => JSON.stringify({ ...JSON.parse(good), pos: [1, 2] }), () => good.replace(/"pos":\[[^,]+/, '"pos":[null')]) {
    box[key] = spoil();
    assert.deepEqual(await find(more), plainLayout(more));
    await new Promise(r => setTimeout(r, 5));
  }

  // No worker, or one that answers nonsense: done on the page instead.
  delete box[key]; answer = new Float64Array(3);
  assert.deepEqual(await find(input), right);
  delete box[key]; globalThis.Worker = undefined;
  assert.deepEqual(await find(input), right);
  // Full storage loses the memory, not the map.
  globalThis.localStorage.setItem = () => { throw new Error('full'); };
  delete box[key];
  assert.deepEqual(await find(input), right);
});

test('what is asked of the map before it is drawn is there when it is', async t => {
  const all = [];
  const element = name => {
    const at = {}, classes = new Set();
    const it = {
      name, at, classes, style: {}, hidden: false, children: [],
      classList: { toggle: (c, on) => { if (on) classes.add(c); else classes.delete(c); }, contains: c => classes.has(c) },
      setAttribute(k, v) { at[k] = String(v); }, setAttributeNS(_, k, v) { at[k] = String(v); },
      getAttribute: k => at[k] ?? null, removeAttribute(k) { delete at[k]; },
      appendChild(c) { it.children.push(c); }, insertBefore(c) { it.children.unshift(c); }, remove() {},
      addEventListener() {}, getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 500 })
    };
    all.push(it);
    return it;
  };
  const fakes = {
    document: { createElement: element, createElementNS: (_, name) => element(name), addEventListener() {}, removeEventListener() {} },
    requestAnimationFrame: f => setTimeout(f, 0),
    // A real one also reports the size once, straight after it starts.
    ResizeObserver: class { constructor(f) { this.f = f; } observe() { queueMicrotask(this.f); } disconnect() {} }
  };
  const saved = {};
  for (const k in fakes) { saved[k] = Object.getOwnPropertyDescriptor(globalThis, k); Object.defineProperty(globalThis, k, { value: fakes[k], configurable: true, writable: true }); }
  t.after(() => { for (const k in saved) if (saved[k]) Object.defineProperty(globalThis, k, saved[k]); else delete globalThis[k]; });

  const ids = Array.from({ length: 12 }, (_, i) => 'c:n' + i);
  const data = {
    nodes: ids.map((id, i) => ({ id, name: id, official: i > 8, icon: id + '.webp' })),
    edges: ids.map((id, i) => ({ a: id, b: ids[(i + 1) % 12], text: 'x' })),
    baseEdges: [{ a: ids[9], b: ids[11], text: 'y', base: true }]
  };
  async function map(early, ask) {
    all.length = 0;
    let picked = null;
    const graph = mountJinxGraph({ mount: element('div'), data, onSelect: s => { picked = s && s.node.id; } });
    if (early) ask(graph);
    const svg = all.find(e => e.name === 'svg');
    while (svg.style.opacity !== '') await new Promise(r => setTimeout(r, 1));
    if (!early) ask(graph);
    await new Promise(r => setTimeout(r, 30));
    graph.destroy();
    return { picked, shown: all.map(e => [e.name, e.at, [...e.classes].sort()]) };
  }
  const asks = {
    nothing: () => {},
    'a character': g => assert.equal(g.focus('c:n3'), true),
    'a character, then the whole map': g => { g.focus('c:n3'); g.fitAll(); },
    'a filter and the base-game jinxes': g => { g.filter(n => !n.official); g.setBaseLayer(true); },
    'the first of a pair': g => { g.setLinkMode(true); g.focus('c:n5'); }
  };
  for (const name in asks) assert.deepEqual(await map(true, asks[name]), await map(false, asks[name]), name);
});

test('/jinxes lists the jinxes before it starts on the map, and asks for no picture up front', async () => {
  const page = await readFile(new URL('../../jinxes.html', import.meta.url), 'utf8');
  const go = page.slice(page.indexOf("fetch('/api/jinxes'"));
  assert.ok(go.indexOf('renderList()') > 0 && go.indexOf('renderList()') < go.indexOf('buildGraph()'));
  const graph = await readFile(new URL('../../assets/jinx-graph.js', import.meta.url), 'utf8');
  assert.equal(graph.split("setAttribute('href'").length, 2, 'one place gives a picture its address');
  const only = graph.indexOf('function loadIcons()');
  assert.ok(only > 0 && graph.indexOf("setAttribute('href'") > only);
});

test('the list under the map is drawn a screen at a time, in order, and a new search drops the rest', async () => {
  const page = await readFile(new URL('../../jinxes.html', import.meta.url), 'utf8');
  const script = page.match(/<script>\s*\/\* \/jinxes: the whole jinx picture[\s\S]*?<\/script>/)[0].replace(/<\/?script>/g, '');
  const elements = {};
  const make = () => ({
    innerHTML: '', textContent: '', value: '', clientWidth: 700, dataset: {}, style: {}, on: {},
    classList: { toggle() {}, add() {}, remove() {}, contains: () => false }, appendChild() {}, querySelectorAll: () => [],
    addEventListener(ev, f) { this.on[ev] = f; }, insertAdjacentHTML(_, html) { this.innerHTML += html; }
  });
  const byId = id => (elements[id] ??= make());
  // Whatever the page puts off runs when the test says so.
  const later = new Map();
  let timer = 0;
  const run = () => { const now = [...later.values()]; later.clear(); now.forEach(f => f()); };
  const count = 90, names = Array.from({ length: count }, (_, i) => 'N' + String(i).padStart(3, '0'));
  const data = {
    nodes: names.map(n => ({ id: n, name: n, slug: n, href: '/c/' + n })).reverse(),
    edges: names.map((n, i) => ({ a: n, b: names[(i + 1) % count], text: 'rule ' + n }))
  };
  let ready;
  const arrived = new Promise(done => { ready = done; });
  const window = { BotcData: { keep: () => null, jumpTo() {} }, addEventListener() {}, pageYOffset: 0 };
  new Function('window', 'document', 'fetch', 'setTimeout', 'clearTimeout', 'requestAnimationFrame', 'history', 'location', script)(
    window, { getElementById: byId, createElement: make },
    async url => url === '/api/jinxes' ? { json: async () => { setImmediate(ready); return data; } } : { ok: false },
    f => { later.set(++timer, f); return timer; }, id => later.delete(id), () => {}, {}, { search: '' });
  await arrived;
  const list = byId('jx-list');
  const shown = () => [...list.innerHTML.matchAll(/jx-list-head"><a [^>]*>([^<]+)/g)].map(m => m[1]);

  assert.ok(shown().length > 5 && shown().length <= 30, 'first go: ' + shown().length + ' of ' + count);
  for (let i = 0; i < 20; i++) run();
  assert.deepEqual(shown(), names, 'all of them, in order, once each');

  const search = byId('jx-list-search');
  search.value = 'n0'; search.on.input.call(search); run();
  assert.ok(shown().length <= 30);
  search.value = 'n001'; search.on.input.call(search);
  for (let i = 0; i < 20; i++) run();
  assert.deepEqual(shown(), ['N000', 'N001'], 'nothing left over from the search before');

  // A letter may be further down than what is drawn so far.
  search.value = ''; search.on.input.call(search); run();
  assert.ok(shown().length <= 30);
  byId('jx-az').on.click({ target: { getAttribute: () => '#jxL-N' } });
  assert.deepEqual(shown(), names);
});
