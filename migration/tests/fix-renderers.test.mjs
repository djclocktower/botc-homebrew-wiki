import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { fixture } from './worker-fixture.mjs';

/* The shared renderers (render-wiki.js, render.js, render-page.js,
   classify.js): adversarial input that used to run super-linear or blow the
   stack, registries keyed by names that collide with Object.prototype, and
   the official-schema export following what the page shows. */

const require = createRequire(import.meta.url);
const WikiRender = require('../../assets/render-wiki.js');
const Render = require('../../assets/render.js');
const PageRender = require('../../assets/render-page.js');
const Classify = require('../../assets/classify.js');
Render.init(WikiRender);
PageRender.init(Render);

// Generous, but far below what the old regexes took (seconds to tens of
// seconds on these inputs).
function fast(label, fn, ms = 1000) {
  const t0 = performance.now();
  const out = fn();
  const took = performance.now() - t0;
  assert.ok(took < ms, label + ' took ' + Math.round(took) + ' ms');
  return out;
}

test('autoSummary is linear on hostile bodies and strips every mark', () => {
  fast('60k newlines', () => WikiRender.autoSummary('\n'.repeat(60000) + 'hello'));
  fast('60k [', () => WikiRender.autoSummary('['.repeat(60000)));
  fast('60k [[', () => WikiRender.autoSummary('[['.repeat(30000)));
  fast('60k spaced lines', () => WikiRender.autoSummary(' \n'.repeat(30000) + '# x'));
  assert.equal(WikiRender.autoSummary('\n'.repeat(60000) + 'hello'), 'hello');
  assert.equal(
    WikiRender.autoSummary('# Head\n{{drop|T}}he {{red|Imp}} meets {{i|the}} [[Imp|demon]] and [a link](https://x.y).\n![pic](art/a.png|right)\n| a | b |'),
    'Head The Imp meets the demon and a link.');
  const long = WikiRender.autoSummary('word '.repeat(1000));
  assert.ok(long.length <= 200 && long.endsWith('…'));
});

test('quotes and callouts nest only so deep, and never take the page down', () => {
  const html = fast('3000 >', () => WikiRender.renderBody('>'.repeat(3000)));
  assert.ok((html.match(/<blockquote/g) || []).length <= 8);
  fast('3000 nested callouts', () => WikiRender.renderBody('::: note\n'.repeat(3000) + 'x'));
  // A custom box of them renders the box rather than throwing.
  assert.match(WikiRender.renderBoxes([{ title: 'T', content: '>>>>'.repeat(1000) }]), /custom-box/);
});

test('headings and trailing whitespace are linear', () => {
  const html = fast('30k spaces in a heading', () => WikiRender.renderBody('# a' + ' '.repeat(30000) + 'b ##'));
  assert.match(html, /<h2[^>]*id="sec-a-b"/);
  assert.match(WikiRender.renderBody('## Title ##'), />Title</);
  // The same shape through the character page's custom boxes and the
  // script page's prose (their own trailing trims).
  const pad = 'a' + ' '.repeat(60000) + 'b';
  fast('custom box', () => Render.renderCharacter({ name: 'X', ability: 'y', customBoxes: [{ title: 't', content: pad }] }, '', ''));
  fast('tok fallback', () => PageRender.renderScriptPage({ name: 'S', synopsis: '[['.repeat(30000) + '\n\n' + pad, characters: [] }, [], {}));
});

test('contents box ids are unique across nested blocks, and its text is plain', () => {
  const headings = [];
  const html = WikiRender.renderBody('[toc]\n# {{red|Imp}} rules\n::: note\n# {{red|Imp}} rules\n:::\n> # {{red|Imp}} rules', { headings });
  const ids = headings.map(h => h.id);
  assert.equal(new Set(ids).size, 3, ids.join(','));
  assert.ok(headings.every(h => h.text === 'Imp rules'));
  assert.ok(!/\{\{red/.test(html.slice(0, html.indexOf('</nav>'))));
});

test('a callout title is not lost when it names no kind', () => {
  assert.match(WikiRender.renderBody('::: Important rule\nx\n:::'), /wiki-callout-note"><div class="wiki-callout-head">Important rule</);
  assert.match(WikiRender.renderBody('::: tip Watch out\nx\n:::'), /wiki-callout-tip"><div class="wiki-callout-head">Watch out</);
  assert.match(WikiRender.renderBody('::: warning\nx\n:::'), /wiki-callout-head">Warning</);
});

test('table cells keep the pipes inside marks', () => {
  const html = WikiRender.renderBody('| {{red|Imp}} | [[Imp|the demon]] | ![](art/a.png|right) |\n| --- | --- | --- |\n| a | b | c |');
  assert.equal((html.match(/<th>/g) || []).length, 3);
  assert.match(html, /wiki-red">Imp</);
  assert.match(html, />the demon</);
  // Brackets that never close fall back to a plain split.
  const plain = WikiRender.renderBody('| [a | b |');
  assert.equal((plain.match(/<td>/g) || []).length, 2);
});

test('[[NAME]] in capitals links only to a character named in capitals', () => {
  const links = WikiRender.linkMap([['meiko', 'MEIKO'], ['undead', 'Undead'], ['shout', 'Shout']]
    .map(([slug, name]) => ({ slug, name, page: 'c/set/' + slug })));
  WikiRender.setOfficialNames({});
  WikiRender.setCharLinks(links);
  const f = s => WikiRender.inlineFormat(s, { marks: 'links' });
  assert.match(f('{{townsfolk|[[MEIKO]]}}'), /href="c\/set\/meiko">MEIKO</);
  assert.match(f('[[Meiko]]'), /href="c\/set\/meiko"/);
  assert.equal(f('[[UNDEAD]]'), '<span class="tok">UNDEAD</span>');
  assert.match(f('[[Undead]]'), /href="c\/set\/undead"/);
  assert.equal(f('[[GROUND]]'), '<span class="tok">GROUND</span>');
  // The page's own reminder token still comes first.
  WikiRender.setReminderTokens(['MEIKO']);
  assert.equal(f('[[MEIKO]]'), '<span class="tok">MEIKO</span>');
  WikiRender.setReminderTokens(null);
  WikiRender.setCharLinks({});
});

test('a [[Name]] two pages share goes to the one from the same set', () => {
  const rows = [
    { slug: 'hierophant', name: 'Hierophant', creator: 'Luis S', page: 'c/homebrews-by-luis/hierophant' },
    { slug: 'hierophant-spear-parts', name: 'Hierophant', creator: 'Spear_', page: 'c/spear-parts/hierophant' },
    { slug: 'imp-two', name: 'Imp', creator: 'Spear_', page: 'c/spear-parts/imp' }
  ];
  const href = (host, text = '[[Hierophant]]') => {
    const html = Render.renderCharacter({ name: 'X', team: 'minion', ability: 'a', examples: [text], ...host }, '', '');
    return (html.match(/wiki-charlink[^>]*href="([^"]+)"/) || [])[1];
  };
  WikiRender.setOfficialNames({ imp: 'Imp' });
  for (const list of [rows, [...rows].reverse()]) {
    WikiRender.setCharLinks(WikiRender.linkMap(list));
    assert.equal(href({ page: 'c/homebrews-by-luis/dreadnaught' }), 'c/homebrews-by-luis/hierophant');
    assert.equal(href({ page: 'c/spear-parts/robot' }), 'c/spear-parts/hierophant');
    // An unsaved page has no address yet, only what is typed.
    assert.equal(href({ appearsIn: 'Spear Parts' }), 'c/spear-parts/hierophant');
    assert.equal(href({ page: 'c/other/thing', creator: 'Somebody, Spear_' }), 'c/spear-parts/hierophant');
    // Nobody's set or creator: the page whose identity is the name.
    assert.equal(href({ page: 'c/other/thing' }), 'c/homebrews-by-luis/hierophant');
    assert.match(href({ page: 'c/spear-parts/robot' }, '[[Imp]]'), /wiki\.bloodontheclocktower/);
    // The last page rendered leaves nothing behind.
    assert.match(WikiRender.inlineFormat('[[Hierophant]]'), /homebrews-by-luis/);
  }
  WikiRender.setCharLinks({});
  WikiRender.setOfficialNames({});
});

test('+ Character links the page that was picked', () => {
  const window = { WikiRender };
  new Function('window', readFileSync(new URL('../../assets/jinx-picker.js', import.meta.url), 'utf8'))(window);
  const items = [
    { official: true, id: 'imp', name: 'Imp' },
    { slug: 'hierophant', name: 'Hierophant' },
    { slug: 'hierophant-spear-parts', name: 'Hierophant' },
    { slug: 'imp-two', name: 'Imp' }, { slug: 'robot', name: 'Robot' }
  ];
  const f = c => window.charMark(c, items);
  assert.equal(f(items[0]), '[[Imp]]');
  assert.equal(f(items[2]), '[Hierophant](/c/hierophant-spear-parts)');
  assert.equal(f(items[3]), '[Imp](/c/imp-two)');
  assert.equal(f(items[4]), '[[Robot]]');
  const html = WikiRender.inlineFormat('{{blue|' + f(items[1]) + '}}', { marks: 'links' });
  assert.equal(html, '<span class="wiki-blue"><a href="/c/hierophant">Hierophant</a></span>');
});

test('[[Name]] registries: prototype names, escaped text, accents and other scripts', () => {
  const key = WikiRender.linkKey;
  WikiRender.setOfficialNames({});
  WikiRender.setCharLinks({});
  // Nothing registered: a pill, never "function Object()".
  assert.equal(WikiRender.inlineFormat('[[Constructor]]'), '<span class="tok">Constructor</span>');
  assert.equal(WikiRender.inlineFormat('[[toString]]'), '<span class="tok">toString</span>');
  const links = {};
  links[key('Constructor')] = 'set/constructor';
  links[key('Tea & Crumpets')] = 'set/tea';
  links[key('Médium')] = 'set/medium';
  links[key('太一')] = 'set/taiyi';
  WikiRender.setCharLinks(links);
  assert.match(WikiRender.inlineFormat('[[Constructor]]'), /href="c\/set\/constructor"/);
  assert.match(WikiRender.inlineFormat('[[Tea & Crumpets]]'), /href="c\/set\/tea">Tea &amp; Crumpets</);
  assert.match(WikiRender.inlineFormat('[[Medium]]'), /href="c\/set\/medium"/);
  assert.match(WikiRender.inlineFormat('[[Médium]]'), /href="c\/set\/medium"/);
  assert.match(WikiRender.inlineFormat('[[太一]]'), /href="c\/set\/taiyi"/);
  // An empty key answers for nobody.
  WikiRender.setCharLinks({ '': 'set/nobody' });
  assert.equal(WikiRender.inlineFormat('[[É!]]'), '<span class="tok">É!</span>');
  assert.equal(WikiRender.inlineFormat('[[ ]]'), '<span class="tok"> </span>');
  WikiRender.setCharLinks({});
  // The official roster and reminder tokens are prototype-safe too.
  WikiRender.setOfficialNames({ imp: 'Imp' });
  assert.equal(WikiRender.inlineFormat('[[constructor]]'), '<span class="tok">constructor</span>');
  WikiRender.setReminderTokens(['Drunk']);
  assert.equal(WikiRender.inlineFormat('[[valueOf]]'), '<span class="tok">valueOf</span>');
  WikiRender.setReminderTokens(null);
  WikiRender.setOfficialNames({});
});

test('collections, rosters and the night order take a character called Constructor', () => {
  const ctor = { slug: 'constructor', name: 'Constructor', team: 'townsfolk', appearsIn: 'Set', firstNight: 5 };
  const other = { slug: 'other', name: 'Other', team: 'townsfolk', firstNight: 3 };
  assert.deepEqual(PageRender.resolveCollectionMembers({ match: ['set'] }, [ctor]).map(c => c.slug), ['constructor']);
  assert.deepEqual(PageRender.sortCollectionMembers({}, [ctor, other]).map(c => c.slug), ['constructor', 'other']);
  const night = PageRender.nightItems([ctor, other], { first: ['other'] });
  assert.deepEqual(night.first.map(it => it.c.slug), ['other', 'constructor']);
  const idx = Render.jinxCharIndex([ctor]);
  assert.equal(idx.byKey.constructor.slug, 'constructor');
  assert.equal(Render.findScriptJinxes([ctor, { ...other, jinxes: [{ name: 'Constructor', text: 'r' }] }]).length, 1);
});

test('jinx lookup keys fold accents the same on both sides', () => {
  const host = { slug: 'h', name: 'Host', page: 'c/my-set/host' };
  assert.deepEqual(Render.jinxLookupKeys({ name: 'Médium' }, host), ['mediummyset', 'medium']);
  // An id that says more than the name still goes first.
  assert.deepEqual(Render.jinxLookupKeys({ name: 'Warden', id: 'warden_potato_patch' }, host),
    ['wardenpotatopatch', 'wardenmyset', 'warden']);
  assert.equal(Render.normJinxId('Médium'), Render.slugId('Médium'));
});

test('the export: traveller art positions, the quote, and jinx ids', () => {
  const abs = p => Render.ART_ABS + p;
  // A traveller whose good art is the same file still exports three positions.
  let s = Render.buildSchema({ name: 'T', team: 'traveller', art: 'art/a.png', artAlt: 'art/a.png', artAlt2: 'art/e.png' });
  assert.deepEqual(s.image, [abs('art/a.png'), abs('art/a.png'), abs('art/e.png')]);
  s = Render.buildSchema({ name: 'T', team: 'traveler', art: 'art/a.png', artAlt2: 'art/e.png' });
  assert.deepEqual(s.image, [abs('art/a.png'), abs('art/a.png'), abs('art/e.png')]);
  s = Render.buildSchema({ name: 'T', team: 'traveller', art: 'art/a.png', artAlt: 'art/g.png' });
  assert.deepEqual(s.image, [abs('art/a.png'), abs('art/g.png')]);
  // Anyone else: at most [regular, flipped], de-duplicated.
  s = Render.buildSchema({ name: 'N', team: 'minion', art: 'art/a.png', artAlt: 'art/b.png', artAlt2: 'art/c.png' });
  assert.deepEqual(s.image, [abs('art/a.png'), abs('art/b.png')]);
  s = Render.buildSchema({ name: 'N', team: 'minion', art: 'art/a.png', artAlt: 'art/a.png' });
  assert.deepEqual(s.image, [abs('art/a.png')]);

  // The quote the page shows is the flavour the export carries.
  s = Render.buildSchema({ name: 'Q', quote: 'New {{red|line}}', flavor: 'Old line' });
  assert.equal(s.flavor, 'New line');

  // A jinx exports the id its target's own export carries.
  const warden = { slug: 'warden-2', name: 'Warden', jsonId: 'warden_potato', creator: 'Potato' };
  const gardener = { slug: 'gardener', name: 'Gardener' };
  Render.setWikiChars(Render.jinxCharIndex([warden, gardener]).byKey);
  s = Render.buildSchema({ name: 'X', jinxes: [
    { slug: 'warden-2', name: 'Warden', text: 'a' },
    { id: 'kept_as_written', name: 'Whoever', text: 'b' },
    { name: 'Gardener', text: 'c' }
  ] });
  assert.deepEqual(s.jinxes.map(j => j.id),
    ['warden2', 'keptaswritten', 'gardener']);
  Render.setWikiChars(null);
});

test('the official wiki link of a name with & is escaped exactly once', () => {
  const html = Render.renderCharacter({ name: 'X', ability: 'y', related: [{ type: 'official', name: 'Tea & Crumpets' }] }, '', '');
  assert.match(html, /href="https:\/\/wiki\.bloodontheclocktower\.com\/Tea_&amp;_Crumpets"/);
  assert.ok(!html.includes('&amp;amp;'));
});

test('a script exports its logo, falling back to the header, absolute either way', () => {
  const meta = sc => JSON.parse(PageRender.buildPageExport('S', 'A', sc.logo || sc.header, [], sc))[0];
  assert.equal(meta({ logo: 'scripts/s-logo.png' }).logo, 'https://botchomebrew.wiki/assets/scripts/s-logo.png');
  assert.equal(meta({ logo: 'https://cdn.example/x.png', header: 'scripts/h.png' }).logo, 'https://cdn.example/x.png');
  assert.equal(meta({ header: 'scripts/h.png' }).logo, 'https://botchomebrew.wiki/assets/scripts/h.png');
  assert.equal(meta({}).logo, undefined);
  const page = PageRender.renderScriptPage({ name: 'S', slug: 's', logo: 'scripts/s-logo.png', characters: [] }, [], {});
  assert.ok(page.includes('https://botchomebrew.wiki/assets/scripts/s-logo.png'));
});

test('a stored classification is never trusted', async t => {
  assert.equal(Classify.classifyPage({ ability: 'x', classification: 'standard' }, 'character'), 'partial');
  const f = await fixture();
  t.after(() => f.finish());
  f.insert('characters', 'bare', { slug: 'bare', name: 'Bare', team: 'townsfolk', art: 'art/x.png', ability: 'Does a thing.', classification: 'standard' });
  for (const q of ['?fields=card', '?fields=grid', '']) {
    const rows = await (await f.request('/characters.json' + q)).json();
    assert.equal(rows.find(r => r.slug === 'bare').classification, 'partial', q);
  }
  // The script page's JSON names the logo of a logo-only script.
  f.insert('scripts', 'logo-only', { slug: 'logo-only', name: 'Logo Only', logo: 'scripts/logo-only-logo.png', characters: [] });
  const json = await (await f.request('/api/page-json?type=script&slug=logo-only')).json();
  assert.equal(json[0].logo, 'https://botchomebrew.wiki/assets/scripts/logo-only-logo.png');
});

test('a picked identity beats another page whose NAME folds to it', () => {
  // Live case: Cambium jinxed with the Outsider Mystic (identity `mystic`)
  // drew the Townsfolk "Mystic ∇", registered first under the name key.
  const { byKey } = Render.jinxCharIndex([
    { slug: 'mystic-the-academy', name: 'Mystic ∇', team: 'townsfolk' },
    { slug: 'mystic', name: 'Mystic', team: 'outsider' }
  ]);
  Render.setWikiChars(byKey);
  const t = Render.resolveJinxTarget({ slug: 'mystic', name: 'Mystic', text: 'x' }, '', null);
  assert.equal(t.slug, 'mystic');
  assert.equal(t.team, 'outsider');
  Render.setWikiChars(null);
});

test('the Night Order box carries dusk, minion info, demon info and dawn', () => {
  const meta = JSON.parse(require('node:fs').readFileSync(new URL('../../assets/night-order.json', import.meta.url))).meta;
  const early = { slug: 'early', name: 'Early', team: 'townsfolk', ability: 'x', firstNight: 10, otherNight: 10 };
  const late = { slug: 'late', name: 'Late', team: 'townsfolk', ability: 'x', firstNight: 30, otherNight: 30 };
  PageRender.setNightMeta(meta);
  try {
    const html = PageRender.renderScriptPage({ slug: 's', name: 'S', characters: ['early', 'late'] }, [early, late], { linkRoot: '' });
    const box = html.slice(html.indexOf('id="sec-nightorder"'));
    const firstCol = box.slice(0, box.indexOf('Other Nights'));
    const names = s => [...s.matchAll(/class="sv-night-name"[^>]*>([^<]+)</g)].map(m => m[1]);
    assert.deepEqual(names(firstCol), ['Dusk', 'Early', 'Minion Info', 'Demon Info', 'Late', 'Dawn']);
    assert.deepEqual(names(box.slice(box.indexOf('Other Nights'))), ['Dusk', 'Early', 'Late', 'Dawn']);
    // The steps are arrangeable: a character put before dusk stays there, in
    // the editor's list, on the page and in the export.
    const order = { first: ['late', '@dusk', 'early'] };
    assert.deepEqual(PageRender.nightItems([early, late], order).first.map(it => it.c.slug),
      ['late', '@dusk', 'early', '@minioninfo', '@demoninfo', '@dawn']);
    const meta = JSON.parse(PageRender.buildPageExport('S', '', '', [early, late], { nightOrder: order }))[0];
    assert.deepEqual(meta.firstNight, ['late', 'dusk', 'early', 'minioninfo', 'demoninfo', 'dawn']);
  } finally { PageRender.setNightMeta(null); }
});

test('a script export writes a jinx with another homebrew character under that character\'s exported id', () => {
  // A Bloodstar import stores `{name}_{set}`; the Esper itself exports
  // as `esper`, and the official app pairs the two by id.
  const esper = { slug: 'esper', name: 'Esper', team: 'minion', ability: 'x',
    page: 'c/the-bootlegger-s-anthology/esper' };
  const vis = { slug: 'visionary-tba', name: 'Visionary', team: 'minion', ability: 'y',
    page: 'c/the-bootlegger-s-anthology/visionary',
    jinxes: [{ id: 'esper_the_bootleggers_anthology', name: 'Esper', text: 'Only 1.' },
             { id: 'elsewhere_not_here', text: 'Untouched.' }] };
  const out = JSON.parse(PageRender.buildPageExport('S', '', '', [esper, vis], {}));
  const e = out.find(x => x.name === 'Esper');
  const v = out.find(x => x.name === 'Visionary');
  assert.deepEqual(v.jinxes.map(j => j.id), [e.id, 'elsewherenothere']);
});

test('a kept JSON (customJson) replaces the built one on script and collection pages, and stays off the feeds', async t => {
  const f = await fixture();
  t.after(() => f.finish());
  const kept = '[{"id":"_meta","name":"As Imported"},{"id":"kept_one","name":"Kept","team":"townsfolk","ability":"x"}]';
  f.insert('scripts', 'kept', { slug: 'kept', name: 'Kept', characters: [], customJson: kept });
  f.insert('collections', 'kept-c', { slug: 'kept-c', id: 'kept-c', displayName: 'Kept C', customJson: kept });
  for (const q of ['type=script&slug=kept', 'type=collection&slug=kept-c']) {
    assert.deepEqual(await (await f.request('/api/page-json?' + q)).json(), JSON.parse(kept), q);
  }
  assert.ok((await (await f.request('/s/kept')).text()).includes('kept_one'));
  assert.ok((await (await f.request('/collection/kept-c')).text()).includes('kept_one'));
  for (const u of ['/scripts.json', '/collections.json']) {
    assert.ok(!(await (await f.request(u)).text()).includes('kept_one'), u);
  }
  // Saved through the editor's route, it is kept; saved empty, it is gone.
  f.db.prepare("INSERT INTO users(id,username,password_hash) VALUES(1,'user-1','')").run();
  f.state.sessions.set('sess:user-1', { userId: 1, username: 'user-1' });
  const save = body => f.request('/api/script', { method: 'POST',
    headers: { Cookie: 'botc_session=user-1', 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  let r = await save({ slug: 'saved', name: 'Saved', author: 'A', characters: [], status: 'published', customJson: kept });
  assert.equal(r.status, 200, await r.clone().text());
  assert.deepEqual(await (await f.request('/api/page-json?type=script&slug=saved')).json(), JSON.parse(kept));
  r = await save({ slug: 'saved', name: 'Saved', author: 'A', characters: [], status: 'published', customJson: '' });
  assert.equal(r.status, 200);
  assert.equal((await (await f.request('/api/page-json?type=script&slug=saved')).json())[0].name, 'Saved');
  // No kept JSON: the wiki builds it as before.
  assert.equal(PageRender.customExport(''), '');
});

test('a paragraph of table rows is a table on character pages and in a script\'s prose', () => {
  const t = '| Players | 5 | 6 |\n|---|---|---|\n| Townsfolk | 3 | *3* |';
  const html = Render.renderCharacter({ name: 'X', team: 'townsfolk', ability: 'a',
    howToRun: ['Before.', t], customBoxes: [{ title: 'Counts', content: t }] }, '', '');
  assert.equal((html.match(/<table class="wiki-table">/g) || []).length, 2);
  // Cells follow the character page's links-only marks: a lone pair of
  // asterisks stays text.
  assert.match(html, /<td>\*3\*<\/td>/);
  assert.equal(Render.paraHTML('| just one line |'), '<p>| just one line |</p>');
  const page = PageRender.renderScriptPage({ name: 'S', synopsis: 'Intro.\n\n' + t, characters: [] }, [], { root: '../' });
  assert.match(page, /<table class="wiki-table">/);
  assert.match(page, /<p>Intro\.<\/p>/);
});

test('typed HTML is rebuilt from a whitelist, MediaWiki marks render', () => {
  const f = (s, o) => WikiRender.inlineFormat(s, o || { marks: 'links' });
  assert.equal(f('<span style="color:#8b2c2c;font-style:italic;padding:0 6px">x</span>'),
    '<span style="color:#8b2c2c;font-style:italic;padding:0 6px">x</span>');
  assert.equal(f('<b>open <i>x</b> y'), '<b>open <i>x</i></b> y');
  assert.equal(f('<script>alert(1)</script></b>'), '&lt;script&gt;alert(1)&lt;/script&gt;');
  assert.equal(f('<img src=x onerror=alert(1)>'), '&lt;img src=x onerror=alert(1)&gt;');
  assert.equal(f('<span onclick="x" style="background:url(x);position:fixed;font-size:900px;margin:-9px;color:expression(1)">s</span>'), '<span>s</span>');
  assert.equal(f('<span title=\'a" onmouseover=x\'>t</span>'), '<span title="a&quot; onmouseover=x">t</span>');
  assert.equal(f('x <3 and a < b'), 'x &lt;3 and a &lt; b');
  assert.equal(f('`<b>c</b>`', {}), '<code class="wiki-code">&lt;b&gt;c&lt;/b&gt;</code>');
  assert.equal(f("'''b''' ''i'' '''''bi''''' don't"), '<strong>b</strong> <em>i</em> <strong><em>bi</em></strong> don\'t');
  assert.equal(f('[https://x.y/a?b=1&c=2 lab] [javascript:alert(1) x]'),
    '<a href="https://x.y/a?b=1&amp;c=2" target="_blank" rel="noopener noreferrer">lab</a> [javascript:alert(1) x]');
  assert.match(WikiRender.renderBody('== Rules ==\n=== Sub ==='), /<h2[^>]*id="sec-rules".*<h3/);
  assert.equal(WikiRender.plainText("<b>B</b><br>''i'' [https://x.y lab]"), 'B i lab');
});

test('a script or collection author line links each credited name on its own', () => {
  // A stub registry: every name has a mark, so a missing one shows.
  Render.setCreators({
    splitCreators: s => String(s || '').split(',').map(n => n.trim()).filter(Boolean),
    markHTMLFor: n => '<i class="creator-mark">' + n[0] + '</i>'
  });
  try {
    const both = '<a class="author-link" href="../author?a=Bim">Bim</a> <i class="creator-mark">B</i>, ' +
      '<a class="author-link" href="../author?a=Cole%20%26%20Co">Cole &amp; Co</a> <i class="creator-mark">C</i>';
    const coll = PageRender.renderCollectionPage({ displayName: 'Set', author: 'Bim, Cole & Co' }, [], { linkRoot: '../' });
    assert.ok(coll.includes('<p class="sv-info-author">by ' + both + '</p>'), coll);
    const script = PageRender.renderScriptPage({ name: 'S', author: ' Bim ,Cole & Co,', characters: [] }, [], { linkRoot: '../' });
    assert.ok(script.includes('<span>by\u00a0' + both + '</span>'), script);
    assert.ok(!/author\?a=[^"]*%2C/.test(coll + script));
    // One name is what it always was; none draws no line.
    const one = '<a class="author-link" href="../author?a=Bim">Bim</a> <i class="creator-mark">B</i>';
    assert.ok(PageRender.renderScriptPage({ name: 'S', author: 'Bim', characters: [] }, [], { linkRoot: '../' })
      .includes('<span>by\u00a0' + one + '</span>'));
    assert.ok(PageRender.renderCollectionPage({ displayName: 'Set', author: 'Bim' }, [], { linkRoot: '../' })
      .includes('<p class="sv-info-author">by ' + one + '</p>'));
    const none = PageRender.renderCollectionPage({ displayName: 'Set', author: ' , ' }, [], { linkRoot: '../' });
    assert.ok(!none.includes('sv-info-author'));
  } finally {
    Render.setCreators(null);
  }
});

test('export ids fit the official schema, stay put, and follow the owner\'s setting', () => {
  const a = { slug: 'warden', name: 'Warden', creator: 'Alex, Sam', page: 'c/odyssey/warden', ability: 'one', firstNight: 10 };
  const b = { ...a, slug: 'warden-odyssey', ability: 'two', firstNight: 11, jinxes: [{ slug: 'warden', name: 'Warden', text: 't' }] };
  const imp = { name: 'Imp', official: true, slug: 'off-imp' };
  assert.equal(Render.exportId(a), 'warden');
  assert.equal(Render.exportId({ ...b, name: 'Renamed', creator: 'Somebody Else' }), 'wardenodyssey');
  assert.equal(Render.exportId({ slug: 'untitled-ab12', name: 'Warden' }), 'wardenab12');
  assert.equal(Render.exportId({ ...a, creator: 'odyssey' }, { mode: 'full' }), 'wardenodyssey', 'a set named after its creator is said once');
  assert.equal(Render.exportId({ ...a, jsonId: 'Warden_HBL' }, { mode: 'name' }), 'wardenhbl');
  assert.equal(Render.exportId(imp, { prefix: 'my', suffix: 'x' }), 'imp');
  const wild = [a, b, imp, { ...a, slug: 'imp', name: 'Imp' }, { ...a, slug: 'w1', name: 'W'.repeat(100) }, { ...a, slug: 'w2', name: 'W'.repeat(100) },
    { slug: '太一', name: '太一' }, { slug: '山海', name: '山海', jinxes: [{ id: 'Not_Here-at all', text: 'u' }] }];
  PageRender.setNightMeta([{ id: 'dawn', firstNight: 100 }]);
  try {
    for (const mode of ['', 'creator', 'set', 'full', 'name']) for (const affix of [{}, { prefix: 'My Own-', suffix: '_v2' }]) {
      const sc = { slug: 'a-very-long-script-name-that-goes-on-and-on', exportIds: { mode, ...affix }, nightOrder: { first: [b.slug, a.slug] } };
      const build = rows => JSON.parse(PageRender.buildPageExport('S', '', '', rows, sc));
      const [meta, ...out] = build(wild);
      const ids = out.map(c => c.id || c);
      assert.equal(new Set(ids).size, ids.length, mode + ids);
      for (const id of ids.concat(out.flatMap(c => (c.jinxes || []).map(j => j.id)))) assert.match(id, /^[a-z0-9]{1,50}$/);
      assert.equal(out[1].jinxes[0].id, ids[0]);
      assert.deepEqual(meta.firstNight.slice(0, 2), [ids[1], ids[0]]);
      const moved = build([...wild].reverse());
      assert.deepEqual(moved.slice(1).map(c => c.id || c).reverse(), ids, 'moving a character changes no id');
    }
  } finally { PageRender.setNightMeta(null); }
});

test('the Worker links a shared [[Name]] inside the page\'s own set', async t => {
  const f = await fixture(); t.after(() => f.finish());
  const text = 'Kills the {{blue|[[Hierophant]]}}.';
  for (const [slug, name, addr] of [['hierophant', 'Hierophant', 'luis/hierophant'],
    ['hierophant-spear', 'Hierophant', 'spear/hierophant'],
    ['robot', 'Robot', 'spear/robot'], ['dread', 'Dread', 'luis/dread']]) {
    f.insert('characters', slug, { name, ability: 'x', lede: text });
    f.db.prepare('UPDATE characters SET url_slug=? WHERE slug=?').run(addr, slug);
  }
  f.insert('collections', 'spear', { slug: 'spear', id: 'spear', displayName: 'Spear', customBoxes: [{ title: 'Note', content: text }] });
  for (const [path, want] of [['/c/luis/dread', 'luis'], ['/c/spear/robot', 'spear'], ['/collection/spear', 'spear']]) {
    const html = await (await f.request(path)).text();
    assert.match(html, new RegExp('wiki-blue"><a class="wiki-charlink" href="[./]*c/' + want + '/hierophant"'), path);
  }
});
