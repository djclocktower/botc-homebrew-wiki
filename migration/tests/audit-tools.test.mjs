/* The client tools: Token Tool, Grimoire Forge, Icon Forge, the text editor's
   scanner, the galleries' page text. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const root = new URL('../../', import.meta.url);
const read = p => readFile(new URL(p, root), 'utf8');
const Grimforge = require('../../assets/grimforge.js');
const roles = require('../../assets/roles.json');
const plain = x => JSON.parse(JSON.stringify(x));

/* ── Grimoire Forge ─────────────────────────────────────────────── */

// What "Apply All Fixes" does to a text.
function applyAll(text) {
  const fixes = Grimforge.lint(text, {}).issues.filter(i => i.sev === 'fix' && i.suggest !== null);
  return Grimforge.applyFixes(text, fixes);
}
const straight = s => s.replace(/[“”]/g, '"').replace(/[‘’]/g, "'");

test('no official ability is changed by a bulk fix, or by tidying', () => {
  for (const role of roles) {
    if (!role.ability) continue;
    assert.equal(applyAll(role.ability), role.ability, role.name);
    assert.equal(straight(Grimforge.normalise(role.ability)), straight(role.ability), role.name);
  }
});

test('wording that is only sometimes wrong survives Apply All Fixes', () => {
  const kept = [
    'Each night, choose a player: the selected player is drunk.',
    'Each night*, a player is selected at random: they die.',
    'Each night, learn how many players on either side of you are evil.',
    'The player to your right side dies.',
    'Once per game, a player is told your character.',
    'If no-one finds out you are the Demon, you win.',
    'You may vote out a player at dusk.',
    'Each night, learn a character type (e.g. a Minion).',
    'If your team would lose, the game continues.',
    'If you choose a Minion, they learn this.'
  ];
  for (const text of kept) {
    assert.equal(applyAll(text), text);
    assert.equal(Grimforge.normalise(applyAll(text)), text);
  }
  // They are still pointed out where they may be wrong.
  const warned = (text, rule) => Grimforge.lint(text, {}).issues.some(i => i.rule === rule && i.sev === 'warn');
  assert.ok(warned(kept[0], 'pick'));
  assert.ok(warned(kept[4], 'betold'));
  assert.ok(warned(kept[6], 'voteout'));
});

test('wording that is always wrong is still fixed', () => {
  assert.equal(applyAll('Each night, pick a player: they die.'), 'Each night, choose a player: they die.');
  assert.equal(applyAll('If you are voted out, you win.'), 'If you are executed, you win.');
  assert.equal(applyAll('Learn a person’s character.'), "Learn a player's character.");
});

test('tidying leaves questions, shouts, big numbers and quotes alone', () => {
  for (const text of [
    'If the Demon dies, does evil win?', 'You win, somehow!', 'You are safe if 1,000 votes are cast.',
    'Each night, choose a player: they learn "evil," if they are.', 'Ask "is this the Demon?"'
  ]) assert.equal(Grimforge.normalise(text), text);
  assert.equal(Grimforge.normalise('Each night,choose a player'), 'Each night, choose a player.');
  assert.equal(Grimforge.normalise('Do you win? [+1 Outsider]'), 'Do you win? [+1 Outsider]');
});

/* ── Token Tool ─────────────────────────────────────────────────── */

// The two ways into the set, lifted out of the page script and run on their own.
async function tokenTool({ chars, search = '', feeds = {}, set = [] }) {
  const src = await read('assets/token-tool.js');
  const slice = (from, to) => {
    const a = src.indexOf(from), b = src.indexOf(to, a);
    assert.ok(a >= 0 && b > a, from);
    return src.slice(a, b);
  };
  const PageRender = await import('../../assets/render-page.js').then(m => m.default || m);
  const fetched = u => {
    const body = feeds[u.split('?')[0]];
    return Promise.resolve({ ok: !!body, status: body ? 200 : 500, json: () => Promise.resolve(body) });
  };
  const box = vm.createContext({
    console, URLSearchParams, PageRender, fetch: fetched, location: { search }, ROOT: '/',
    BotcData: { script: () => Promise.resolve() }, messages: [], startSet: set.slice(), startChars: chars, startRoles: roles
  });
  vm.runInContext(`
    var allChars = startChars, charBySlug = {}, officialById = {}, setSlugs = startSet;
    allChars.forEach(function (c) { charBySlug[c.slug] = c; });
    function esc(s) { return String(s == null ? '' : s); }
    function showMsg(kind, text) { messages.push(text); }
    function saveExt() {} function saveOvr() {} function resetCounts() {}
    var ovrBySlug = {}, session = { key: function (k) { return k; } };
    ${slice('  function needOk(', '  /* ---- data load')}
    ${slice('  function norm(x)', '  /* ---- the character panel')}
    ${slice('  function normTeam(t)', '  function parseScriptJson(')}
    ${slice('  function parseScriptJson(', '\n  }\n')}
    }
    startRoles.forEach(function (r) { officialById[norm(r.id)] = r; if (r.name) officialById[norm(r.name)] = r; });
  `, box);
  return box;
}
const wiki = (slug, name, more = {}) => ({ slug, name, team: 'townsfolk', ability: 'x', ...more });

test('Print Tokens: a script brings its official characters, and names what is missing', async () => {
  const box = await tokenTool({
    chars: [wiki('alpha', 'Alpha')], search: '?script=mix', set: ['alpha'],
    feeds: { 'scripts.json': [{ slug: 'mix', characters: ['alpha', 'off-imp', 'off-monk', 'gone-one'] }] }
  });
  await vm.runInContext('ingestUrl(session)', box);
  assert.deepEqual(plain(vm.runInContext('setSlugs', box)), ['alpha', 'off-imp', 'off-monk']);
  assert.match(box.messages.join(' '), /gone-one/);
});

test('Print Tokens: a collection is its members, and a failed load keeps the set', async () => {
  const chars = [wiki('alpha', 'Alpha', { appearsIn: 'Handmade' }), wiki('beta', 'Beta'), wiki('gamma', 'Gamma', { appearsIn: 'Handmade' })];
  const collections = [{ id: 'handmade', slug: 'Handmade', displayName: 'Handmade', match: ['handmade'], include: ['beta'], exclude: ['gamma'] }];
  const good = await tokenTool({ chars, search: '?collection=handmade', set: ['gamma'], feeds: { 'collections.json': collections } });
  await vm.runInContext('ingestUrl(session)', good);
  assert.deepEqual(plain(vm.runInContext('setSlugs', good)).sort(), ['alpha', 'beta']);

  const bad = await tokenTool({ chars, search: '?collection=handmade', set: ['gamma'] });
  await vm.runInContext('ingestUrl(session)', bad);
  assert.deepEqual(plain(vm.runInContext('setSlugs', bad)), ['gamma']);
  assert.match(bad.messages.join(' '), /left as it was/);
});

test('an imported JSON gives every character a slug of its own', async () => {
  const box = await tokenTool({ chars: [] });
  box.input = JSON.stringify([
    { id: '太一', name: '太一', team: 'townsfolk', ability: 'a' },
    { id: '东皇', name: '东皇', team: 'townsfolk', ability: 'b' },
    { id: 'same', name: 'One', team: 'minion', ability: 'c' },
    { id: 'same', name: 'Two', team: 'minion', ability: 'd' },
    { id: 'same', name: 'Two', team: 'minion', ability: 'd' }
  ]);
  const slugs = plain(vm.runInContext('parseScriptJson(input).ext.map(function (c) { return c.slug; })', box));
  assert.equal(slugs.length, 4);
  assert.equal(new Set(slugs).size, 4);
});

test('the token toolkit ships every Python file it imports', async () => {
  const manifest = await read('assets/tokens/manifest.json');
  for (const file of ['gen.py', 'glyphs.py', 'deco.py', 'reminder.py', 'web_render.py']) {
    assert.ok(manifest.includes(`"${file}"`), file);
  }
});

const py = spawnSync('python3', ['-c', 'import PIL, numpy']).status === 0;
test('long, unspaced and non-Latin text stays on the token', { skip: py ? false : 'needs python3 with Pillow and numpy' }, () => {
  const out = spawnSync('python3', ['-c', `
import json, sys
sys.path.insert(0, '.')
import gen, glyphs, numpy as np
def low(t):
    m = np.array(gen.render_ability(t))[:, :, 3]
    ys = np.where((m > 40).any(axis=1))[0]; xs = np.where((m > 40).any(axis=0))[0]
    return [int(ys.max()), int(xs.min()), int(xs.max()), m.shape[1], bool(gen.fits)]
long = 'Each night, choose a player & learn if they are evil, drunk or poisoned. ' * 4
r = {'usual': low('Each night, choose a player: they die.'), 'long': low(long), 'word': low('x' * 90)}
glyphs.begin(); gen.render_name('Полиция'); r['cyrillic'] = sorted(glyphs.bad)
glyphs.begin(); gen.render_name('شرطي'); r['arabic'] = len(glyphs.bad)
print(json.dumps(r))
`], { cwd: fileURLToPath(new URL('assets/tokens/', root)), env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' }, encoding: 'utf8' });
  assert.equal(out.status, 0, out.stderr);
  const r = JSON.parse(out.stdout);
  assert.equal(r.usual[4], true);
  assert.ok(r.long[0] <= 348, 'long text ends above the picture: ' + r.long);
  assert.ok(r.word[1] > 0 && r.word[2] < r.word[3] - 1, 'an unbroken word stays inside: ' + r.word);
  assert.deepEqual(r.cyrillic, []);
  assert.ok(r.arabic > 0);
});

/* ── Icon Forge ─────────────────────────────────────────────────── */

test('a paint-bucket tap on a turned, mirrored icon lands where it was drawn', async () => {
  const src = await read('assets/iconforge/engine.js');
  const box = vm.createContext({});
  vm.runInContext(src.slice(src.indexOf('function turnFit('), src.indexOf('/** Deterministic pseudo-random')).replace(/export /g, ''), box);
  const { turnedSpot, unturnedSpot } = box;
  for (const opts of [{ flipH: false, rotate: 0 }, { flipH: true, rotate: 0 }, { flipH: false, rotate: 90 },
    { flipH: true, rotate: 33 }, { flipH: false, rotate: -140 }]) {
    const at = turnedSpot(opts, 0.3, 0.7), back = unturnedSpot(opts, at.x, at.y);
    assert.ok(Math.abs(back.x - 0.3) < 1e-9 && Math.abs(back.y - 0.7) < 1e-9, JSON.stringify(opts));
  }
  assert.ok(Math.abs(turnedSpot({ flipH: true, rotate: 0 }, 0.3, 0.7).x - 0.7) < 1e-9);
  const quarter = turnedSpot({ flipH: false, rotate: 90 }, 1, 0.5);      // the right edge goes to the bottom
  assert.ok(Math.abs(quarter.x - 0.5) < 1e-9 && Math.abs(quarter.y - 1) < 1e-9);
});

test('the parchment sliders reach the details, and every slider has a name', async () => {
  const engine = await read('assets/iconforge/engine.js');
  assert.match(engine, /whiteFill = clipToMask\(cloneCanvas\(whiteFieldCached\), masks\.white\)/);
  const html = await read('iconforge.html');
  const ranges = html.match(/<input type="range"[^>]*>/g);
  assert.ok(ranges.length > 30);
  for (const tag of ranges) {
    const id = (tag.match(/ id="([^"]+)"/) || [])[1];
    assert.ok(/aria-label=/.test(tag) || (id && html.includes(`for="${id}"`)), tag);
  }
});

test('the hand-made blur keeps a mask’s weight', async () => {
  const src = await read('assets/iconforge/engine.js');
  const box = vm.createContext({});
  vm.runInContext(src.slice(src.indexOf('function blurRows('), src.indexOf("/** ctx.filter's blur")), box);
  for (const sigma of [0.3, 1.2, 3, 8]) {
    const n = 80, plane = new Float32Array(n * n);
    for (let y = 30; y < 50; y++) for (let x = 25; x < 55; x++) plane[y * n + x] = 255;
    const out = box.blurRows(box.blurRows(plane, n, n, sigma), n, n, sigma);
    const sum = a => a.reduce((s, v) => s + v, 0);
    assert.ok(Math.abs(sum(out) / sum(plane) - 1) < 0.01, `sigma ${sigma}`);
    assert.ok(Math.abs(out[40 * n + 26] - out[40 * n + 53]) < 0.5, 'even on both sides');
    assert.ok(sigma < 1 || out[40 * n + 24] > 1, 'it spreads');
  }
});

/* ── the text editor's scanner ──────────────────────────────────── */

test('the scanner leaves out what people wrote on a server-drawn page', async () => {
  const src = await read('assets/text-scan.js');
  const el = (cls, parent, attrs = {}) => ({
    nodeType: 1, nodeName: 'DIV', parentNode: parent, cls,
    hasAttribute: a => a in attrs, getAttribute: a => (a in attrs ? attrs[a] : null),
    closest(sel) { for (let n = this; n; n = n.parentNode) if (sel.split(/,\s*/).includes('.' + n.cls)) return n; return null; }
  });
  const text = (value, parent) => ({ nodeType: 3, nodeValue: value, parentNode: parent });
  const body = el('page', null);
  const card = el('recent-card', body, { 'aria-label': 'Card label of theirs' });
  const featured = el('featured-card', body);
  const nodes = [
    text('Browse the wiki', body), text('Their character', el('recent-name', card)), text('by Somebody', el('featured-meta', featured)),
    text('View Full Page', el('featured-link', featured)), text('Their own prose here', el('wiki-body', body))
  ];
  body.querySelectorAll = () => [card, el('box', body, { title: 'A tooltip of ours' })];
  const doc = {
    body, querySelector: () => null, querySelectorAll: () => [],
    createTreeWalker: () => { let i = 0; return { nextNode: () => nodes[i++] || null }; }
  };
  const window = { SiteText: { skip: n => !!n.closest('.wiki-body') } };
  const box = vm.createContext({
    window, document: {}, console, NodeFilter: { SHOW_TEXT: 4 },
    DOMParser: class { parseFromString() { return doc; } }
  });
  vm.runInContext(src, box);
  const api = Object.values(window).find(v => v && v.scanHTML);
  assert.deepEqual(plain(api.scanHTML('', '/').entries.map(e => e.text)),
    ['Browse the wiki', 'View Full Page', 'A tooltip of ours']);
});

/* ── the galleries' page text ───────────────────────────────────── */

test('gallery text: a missing piece is the original, an empty one is nothing', async () => {
  const src = await read('assets/starlit.js');
  const from = src.indexOf('  function drawPageText('), to = src.indexOf('  /* The Credits section', from);
  const box = vm.createContext({ parts: {} });
  vm.runInContext(`
    var ORIGINAL = { intro: 'I', synopsis: 'S', overview: 'O' };
    var window = { WikiRender: { inlineFormat: function (t) { return '<' + t + '>'; }, renderBody: function (t) { return '<' + t + '>'; } } };
    function $(id) { return parts[id] = parts[id] || {}; }
    var document = { querySelector: function () { return $('by'); } };
    function drawHeroMark() {} function drawCredits() {}
    ${src.slice(from, to)}
    function shown(page) { drawPageText(page); return [parts.by.innerHTML, parts['sg-synopsis'].innerHTML, parts['sg-overview'].innerHTML]; }
  `, box);
  const shown = page => { box.page = page; return plain(vm.runInContext('shown(page)', box)); };
  assert.deepEqual(shown(null), ['I', 'S', 'O']);
  assert.deepEqual(shown({ intro: 'x', overview: '' }), ['<x>', 'S', '']);
  assert.match(src, /if \(d\.overview === DEFAULT_OVERVIEW\) delete d\.overview;/);
});

/* ── a request that never arrives ───────────────────────────────── */

test('pinning, removing, reporting and giving up a mark say when they failed', async () => {
  const comments = await read('assets/comments.js');
  for (const call of ['pin', 'delete', 'report']) {
    const at = comments.indexOf(`post('/api/comments/${call}'`);
    assert.match(comments.slice(at, at + 420), /\.catch\(function \(\) \{[^}]*alert\(NOT_SENT\)/, call);
  }
  assert.match(await read('assets/mark-editor.js'), /btn\.disabled = false; msg\('err', 'Could not remove your mark\.'\)/);
  assert.match(await read('creators.html'), /\.catch\(function \(\) \{ b\.disabled = false;/);
});
