// The editors, Mass Import and their widgets: names that are not Latin
// letters or that Object already uses, ids that repeat, text over the wiki's
// caps, and work that has not been saved yet.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { buildBundle } from '../../worker/bloodstar.js';

const read = path => readFile(new URL('../../' + path, import.meta.url), 'utf8');
const plain = x => JSON.parse(JSON.stringify(x));
async function importer() {
  const context = vm.createContext({ window: {} });
  vm.runInContext(await read('assets/importer.js'), context);
  return context.window.Importer;
}
const char = (id, name, ability, more) => ({ id, name, team: 'townsfolk', ability, ...more });

test('bundle: one id on two characters keeps both, a true repeat is skipped', () => {
  const b = buildBundle([
    char('dup', 'First', 'One.'), char('dup', 'Second', 'Two.'), char('dup', 'First', ' one. '),
    char('dup_2', 'Third', 'Three.'), 'spy', 'spy', char('', 'No Id', 'x')
  ], null, {}, []);
  assert.deepEqual(b.characters.map(c => [c.id, c.name]),
    [['dup', 'First'], ['dup_3', 'Second'], ['dup_2', 'Third'], ['spy', 'spy'], ['No Id', 'No Id']]);
});

test('bundle: odd entries are read or skipped, never thrown on', () => {
  const odd = [null, undefined, 0, 7, true, [], [null], {}, '', '  ', { id: null }, { id: 5 }, { id: {} },
    { id: '_meta', name: 3, bootlegger: 'x', logo: 9 }, { id: 'constructor', name: 'Constructor', team: 'constructor' },
    { id: '__proto__', name: '__proto__' }, { id: 'a', name: ['x'], team: 4, ability: { a: 1 }, image: [null], jinxes: [null, 3], reminders: 'x', special: 'y', flavor: 2, attribution: 8, firstNightReminder: 4 }];
  const b = buildBundle(odd, null, {}, []);
  assert.ok(b.characters.some(c => c.name === 'Constructor' && c.team === 'townsfolk'));
  assert.ok(b.characters.every(c => typeof c.name === 'string' && typeof c.ability === 'string'));
  for (const x of [null, {}, 'x', 4]) assert.deepEqual(buildBundle(x, null, {}, []).characters, []);
});

test('importer: a repeated id reaches the roster, the night order and the jinxes', async () => {
  const I = await importer();
  const b = buildBundle([
    { id: '_meta', name: 'Set', firstNight: ['dusk', 'dup', 'solo', 'dup', 'dawn'] },
    char('dup', 'First', 'One.', { firstNight: 5, jinxes: [{ id: 'solo', reason: 'A.' }] }),
    char('dup', 'Second', 'Two.', { firstNight: 9, jinxes: [{ id: 'solo', reason: 'B.' }] }),
    char('solo', 'Solo', 'Three.', { firstNight: 7 })
  ], null, {}, []);
  const rows = I.plan(b, I.ownIndex([]));
  assert.equal(new Set(rows.map(r => r.id)).size, 3);
  rows.forEach(r => { r.slug = r.target = r.name.toLowerCase(); });
  assert.deepEqual(plain(I.roster(rows, 'script')), ['first', 'second', 'solo']);
  assert.deepEqual(plain(I.metaNight(b, rows).nightOrder.first), ['@dusk', 'first', 'solo', 'second', '@dawn']);
  const j = I.jinxes(b, rows, 'script');
  assert.deepEqual(plain(j.byOwner), {
    first: [{ name: 'Solo', text: 'A.', slug: 'solo' }], second: [{ name: 'Solo', text: 'B.', slug: 'solo' }] });
});

test('importer: names in other alphabets and names Object uses', async () => {
  const I = await importer();
  const b = buildBundle([
    char('taiyi', '太一', '甲', { jinxes: [{ id: '守卫', reason: 'A.' }, { id: '国王', reason: 'B.' }] }),
    char('guard', '守卫', '乙'), char('king', '国王', '丙'), char('constructor', 'Constructor', 'C.')
  ], null, {}, []);
  assert.notEqual(I.abilityKey('甲'), I.abilityKey('乙'));
  const rows = I.plan(b, I.ownIndex([{ slug: 'u-1', name: '太一', created_at: '1' }]), I.wikiIndex([]));
  assert.deepEqual(rows.map(r => r.kind), ['update', 'new', 'new', 'new']);
  rows.forEach((r, i) => { r.slug = r.target = 'p' + i; });
  assert.deepEqual(plain(I.jinxes(b, rows, 'script').byOwner.p0).map(x => x.slug), ['p1', 'p2']);
  // The page's own tag table is keyed by row id too.
  assert.doesNotMatch(await read('mass-upload.html'), /\btags = \{\}/);
});

test('importer: text over the caps is cut and named, the rest is left alone', async () => {
  const I = await importer();
  const set = { name: 'S', author: 'a'.repeat(90), synopsis: 'x'.repeat(4001), gameplay: 'fine',
    customBoxes: [{ title: 'Changelog', content: 'y'.repeat(5000) }] };
  const cut = I.fit(set, 'set', 'Script');
  assert.deepEqual([set.author.length, set.synopsis.length, set.gameplay, set.customBoxes[0].content.length], [80, 4000, 'fine', 4000]);
  assert.equal(cut.length, 3);
  assert.ok(cut.every(c => c.startsWith('Script ')));
  assert.deepEqual(plain(I.fit({ title: 'T', body: 'b' }, 'page')), []);
  // The caps are the server's own.
  const worker = await read('worker/worker.js');
  const caps = name => worker.match(new RegExp('const ' + name + '[^{]*\\{([^}]*)\\}'))[1];
  assert.match(caps('PAGE_FIELD_CAPS'), /synopsis: 4000/);
  assert.match(caps('PAGE_FIELD_CAPS'), /description: 2000/);
  assert.match(caps('WIKI_FIELD_CAPS'), /body: 60000/);
});

function fakePage() {
  const on = {}, leave = [];
  const window = { addEventListener: (t, f) => { if (t === 'beforeunload') leave.push(f); } };
  window.document = { addEventListener: (t, f) => { (on[t] = on[t] || []).push(f); } };
  return {
    window,
    fire: (t, isTrusted) => (on[t] || []).forEach(f => f({ isTrusted })),
    warns: () => { let n = 0; leave.forEach(f => f({ preventDefault: () => n++ })); return n; }
  };
}

test('unsaved: warns only for a real change somebody made', async () => {
  const p = fakePage();
  vm.runInContext(await read('assets/unsaved.js'), vm.createContext(p.window));
  vm.runInContext('this.window = this', vm.createContext(p.window));
  const Unsaved = p.window.Unsaved;
  let form = { name: 'A' };
  const g = Unsaved.watch(() => form);
  form.name = 'B'; p.fire('input', true);
  assert.equal(p.warns(), 0, 'nothing before the page has loaded');
  g.saved(); form.name = 'C'; p.fire('input', false);
  assert.equal(p.warns(), 0, 'a script filling the form in is not a change');
  p.fire('input', true);
  assert.equal(p.warns(), 1);
  form.name = 'B';
  assert.equal(p.warns(), 0, 'put back as it was');
  form.name = 'D'; p.fire('input', true);
  const m = g.mark(); form.name = 'E'; p.fire('input', true); g.saved(m);
  assert.equal(p.warns(), 1, 'typed while the save was in flight');
  g.saved(g.mark());
  assert.equal(p.warns(), 0);
});

test('token-auto: a token put in by hand is not replaced by one still drawing', async () => {
  let posted = [], worker, change;
  const tick = { checked: true, addEventListener: (t, f) => { change = f; } };
  class Worker { constructor() { worker = this; } postMessage(m) { posted.push(m); } }
  const window = {}, document = { getElementById: () => tick, querySelector: () => null };
  const context = vm.createContext({ window, document, Worker, setTimeout, clearTimeout, Promise, console, URL,
    BotcData: { asset: x => x }, location: { href: 'https://x/' },
    fetch: async () => ({ ok: true, json: async () => ({ v: 1, files: {} }) }) });
  context.window.BotcData = context.BotcData;
  vm.runInContext(await read('assets/token-auto.js'), context);
  const applied = [];
  const mounted = window.TokenAuto.mount({
    hasToken: () => false, art: () => 'data:image/png;base64,AAAA', apply: u => applied.push(u), hint: () => {},
    gather: () => ({ name: 'N', ability: 'A', team: 'demon' })
  });
  const tickOver = () => new Promise(r => setTimeout(r, 5));
  const answerAll = async () => {
    for (let i = 0; i < 8; i++) {
      await tickOver();
      const m = posted.shift();
      if (m) worker.onmessage({ data: { type: 'result', id: m.id, res: { png: 'QQ==' } } });
    }
  };
  change(); await tickOver();
  mounted.manual();
  await answerAll();
  assert.deepEqual(applied, []);
  assert.equal(mounted.drawn(), false);
  change(); await answerAll();
  assert.equal(applied.length, 1);
  assert.equal(mounted.drawn(), true);
});

test('editors: a new page is never made on a name the check could not clear', async () => {
  const create = await read('create.html');
  assert.doesNotMatch(create, /\bj\.mine\b/);
  assert.match(create, /j\.taken \? j\.suggestion/);
  for (const f of ['create.html', 'publish-script.html', 'publish-collection.html', 'mass-upload.html']) {
    const html = await read(f), at = html.indexOf('/api/slug-check');
    assert.ok(at > 0, f);
    assert.match(html.slice(at - 600, at + 1200), /throw|reject/, f + ' stops on a failed check');
  }
});

test('editors: every page with a form warns, and a wiki page save carries its stamp', async () => {
  for (const f of ['create.html', 'edit.html', 'publish-collection.html', 'publish-page.html', 'publish-news.html']) {
    const html = await read(f);
    assert.match(html, /assets\/unsaved\.js/, f);
    assert.match(html, /Unsaved\.watch\(/, f);
  }
  assert.match(await read('publish-page.html'), /baseUpdatedAt/);
  assert.match(await read('edit.html'), /botc-page-saved/);
});

test('editors: every inline script parses', async () => {
  for (const f of ['create', 'edit', 'publish-script', 'publish-collection', 'publish-page', 'publish-news', 'script',
    'mass-upload', 'account', 'dashboard', 'messages', 'history', 'suggestions', 'drafts', 'favorites']) {
    const html = await read(f + '.html');
    for (const m of html.matchAll(/<script(?![^>]*\b(?:src|type)=)[^>]*>([\s\S]*?)<\/script>/g)) new vm.Script(m[1], { filename: f });
  }
});
