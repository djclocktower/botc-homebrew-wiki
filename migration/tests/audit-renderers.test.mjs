// The renderers' invariants: finished tags are never re-scanned, a page's own
// CSS stays inside its rules, one odd row never takes a list down, and an
// exported script's ids are present and distinct.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';

const require = createRequire(import.meta.url);
const Render = require('../../assets/render.js');
const PageRender = require('../../assets/render-page.js');
const Wiki = require('../../assets/render-wiki.js');
const CustomCSS = require('../../assets/custom-css.js');
const Classify = require('../../assets/classify.js');
const Creators = require('../../assets/creators.js');
const Search = require('../../assets/search-core.js');
const CF = require('../../assets/char-filters.js');
Render.init(Wiki);
Render.setCreators(Creators);
PageRender.init(Render);
CF.init({ Classify, splitCreators: Creators.splitCreators });

const read = f => readFileSync(new URL('../../' + f, import.meta.url), 'utf8');

/* Every tag in a piece of HTML as {name, attrs}, read the way a browser
   does: an attribute value ends at its own quote. */
function tagsOf(html) {
  const out = [];
  const tag = /<([a-z][a-z0-9]*)((?:\s+[^\s=>"]+(?:="[^"]*")?)*)\s*\/?>/gi;
  for (const m of html.matchAll(tag)) {
    out.push({ name: m[1].toLowerCase(), attrs: [...m[2].matchAll(/\s+([^\s=>"]+)(?:="[^"]*")?/g)].map(a => a[1].toLowerCase()) });
  }
  // Nothing that opens a tag was left out by the pattern above.
  assert.equal(out.length, (html.match(/<[a-z]/gi) || []).length, html);
  return out;
}
const ALLOWED = new Set(['href', 'target', 'rel', 'class', 'title', 'src', 'alt', 'loading', 'decoding', 'style']);
function assertClean(html, from) {
  for (const t of tagsOf(html)) {
    for (const a of t.attrs) assert.ok(ALLOWED.has(a), `${a} on <${t.name}> from ${JSON.stringify(from)}: ${html}`);
  }
}

test('a mark is never looked for inside a finished tag', () => {
  const cases = [
    '[a](https://x.test/[b](https://y.test/) zz=1 )',
    '[a](https://x.test/**b** zz=1)',
    '[a](https://x.test/{{red|b}})',
    '![[a](/c/x)](art/x.png)',
    '![`x zz=1 `](art/x.png)',
    '`[a](/c/x)` [`b zz=1`](/c/y)',
    '[[A [b](/c/x) zz=1]]',
    '{{red|[a](/c/{{blue|x}})}}'
  ];
  for (const c of cases) {
    assertClean(Wiki.inlineFormat(c, { linkRoot: '' }), c);
    assertClean(Wiki.inlineFormat(c, { linkRoot: '', marks: 'links' }), c);
    assertClean(Wiki.renderBody(c, { linkRoot: '' }), c);
  }
});

test('random piles of marks only ever make whitelisted attributes', () => {
  let seed = 12345;
  const rnd = () => {
    seed = seed + 0x6D2B79F5 | 0;
    let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
  const bits = ['[', ']', '(', ')', '](', '[[', ']]', '![', '**', '*', '`', '~~', '{{red|', '{{i|', '{{drop|', '}}',
    '|', 'https://x.test/', '/c/a', 'art/a.png', ' ', 'zz=1', '"', '\'', '<b>', '</b>', '<span title="a">', 'word', '\\', '|300', '\n'];
  for (let i = 0; i < 6000; i++) {
    let s = '';
    for (let n = 2 + rnd() * 14 | 0; n--;) s += bits[rnd() * bits.length | 0];
    assertClean(Wiki.inlineFormat(s, { linkRoot: '' }), s);
    assertClean(Wiki.inlineFormat(s, { linkRoot: '', marks: 'links' }), s);
  }
});

test('the marks still nest', () => {
  const f = (s, marks) => Wiki.inlineFormat(s, { linkRoot: '', marks });
  for (const marks of ['links', undefined]) {
    assert.match(f('{{red|[a](/c/x)}}', marks), /^<span class="wiki-red"><a [^>]*href="[^"]*c\/x"[^>]*>a<\/a><\/span>$/);
    assert.match(f('[**b** c](/c/x)', marks), /<a [^>]*><strong>b<\/strong> c<\/a>/);
    assert.equal(f('{{red|{{i|Imp}}}}', marks), '<span class="wiki-red"><em>Imp</em></span>');
    assert.equal(f('{{i|{{red|Imp}}}}', marks), '<em><span class="wiki-red">Imp</span></em>');
    assert.match(f('{{red|{{drop|T}}}}he', marks), /^<span class="wiki-red"><span class="dropcap">T<\/span><\/span>he$/);
  }
  assert.equal(f('`**a**`'), '<code class="wiki-code">**a**</code>');
  assert.equal(Wiki.plainText('{{red|[a](/c/x)}} **b**'), 'a b');
});

test('custom CSS keeps every bracket inside the rule that opened it', () => {
  const rest = '.b{color:blue}';
  const keep = ':is(.ucss,#ucss) .b{color:blue}';
  for (const css of ['.a{width:calc(1px}', '.a{--x:[}', '.a{color:x)}', '.a{x:(]}', '.a:not(.c{color:red}', '.a[b{color:red}']) {
    const r = CustomCSS.clean(rest + css);
    assert.ok(r.css.includes(keep), css + ' -> ' + r.css);
    assert.ok(!/[([]/.test(r.css.replaceAll(':is(.ucss,#ucss)', '')), r.css);
    assert.ok(r.warnings.length, css);
  }
  // "&" outside a string, and a condition left open.
  assert.ok(!CustomCSS.clean('.a{color:red;x:&}').css.includes('&'));
  assert.ok(!CustomCSS.clean('@media (min-width:1px{.a{color:red}}').css.includes('@media'));
  // The ordinary uses are untouched.
  const ok = CustomCSS.clean('.a:not(.b)[c]{width:calc(100% - (2px + 1px));content:"& ( [";background:url(/assets/x(1).png)}').css;
  assert.match(ok, /calc\(100% - \(2px \+ 1px\)\)/);
  assert.match(ok, /content:\s*"& \( \["/);
});

const odd = [5, true, {}, ['x', 7, null], 'x', '\ud800x'];
const FIELDS = ['name', 'team', 'ability', 'tags', 'creator', 'appearsIn', 'appearsInFrom', 'lede', 'quote', 'iconBy',
  'translatedBy', 'pronunciation', 'summaryBullets', 'howToRun', 'callout', 'examples', 'tips', 'bluffing', 'fighting',
  'jinxes', 'customBoxes', 'related', 'reminders', 'special', 'slug', 'jsonId', 'firstNight'];
const plain = { slug: 'plain', name: 'Plain', team: 'minion', ability: 'Each night, x.', tags: 'Poison', creator: 'Ann', page: 'c/s/plain' };

test('one odd row never stops a page, a list or the search', () => {
  for (const k of FIELDS) {
    for (const v of odd) {
      const rows = [{ ...plain, slug: 'odd', name: 'Odd', [k]: v }, plain];
      const what = k + ' ' + JSON.stringify(v);
      assert.doesNotThrow(() => {
        Render.renderCharacter(rows[0], '', '../');
        PageRender.renderRosterCards(rows, '', {});
        PageRender.buildPageExport('n', '', '', rows, { nightOrder: { first: ['plain'] }, jinxEdits: { off: ['odd|plain'] } });
        PageRender.renderScriptPage({ slug: 's', name: 's', characters: ['odd', 'plain'] }, rows, { linkRoot: '../' });
        CF.barModel(rows, () => null);
        for (const sort of ['name', 'ability']) CF.applyState(rows, { ...CF.blankState(), sort, excludeTags: ['X'] }, {});
        for (const group of ['team', 'author', 'set', 'none']) {
          CF.batchedHTML(CF.sections(rows, group, CF.makeSetOf([], [])), c => CF.card(c));
        }
      }, what);
      const index = Search.createIndex({ characters: rows, extra: {} }, '');
      assert.ok(index.search('plain').results.some(r => r.item.name === 'Plain'), what);
    }
  }
});

test('a text value where a list belongs is drawn as one line', () => {
  const html = Render.renderCharacter({ ...plain, summaryBullets: 'one', howToRun: 'two', iconBy: 5 }, '', '../');
  assert.match(html, /<li>one<\/li>/);
  assert.match(html, /<p>two<\/p>/);
  assert.match(html, /Icon by:<\/dt><dd class="info-credit">5</);
});

test('a picked jinx is with that character or nobody', () => {
  const a = { slug: 'a', name: 'A', team: 'minion', jinxes: [{ slug: 'warden-odyssey', name: 'Warden', text: 't' }] };
  const other = { slug: 'warden', name: 'Warden', team: 'townsfolk' };
  const picked = { slug: 'warden-odyssey', name: 'Warden', team: 'townsfolk' };
  assert.equal(Render.findScriptJinxes([a, other]).length, 0);
  for (const roster of [[a, other, picked], [a, picked, other]]) {
    const found = Render.findScriptJinxes(roster);
    assert.equal(found.length, 1);
    assert.equal(found[0].b, picked);
  }
  // Typed by name, a jinx still finds whoever answers to it.
  const typed = { ...a, jinxes: [{ name: 'Warden', text: 't' }] };
  assert.equal(Render.findScriptJinxes([typed, other])[0].b, other);
  // An identity beats somebody else's name.
  const named = { slug: 'x-y', name: 'Ghost', team: 'demon' }, real = { slug: 'ghost', name: 'Spook', team: 'demon' };
  const g = { slug: 'g', name: 'G', jinxes: [{ slug: 'ghost', name: 'Spook', text: 't' }] };
  assert.equal(Render.findScriptJinxes([g, real, named])[0].b, real);
  // Nor does the export pair the namesake with a jinx for somebody absent.
  const out = JSON.parse(PageRender.buildPageExport('s', '', '', [a, other], {}));
  assert.deepEqual(out[1].jinxes.map(j => j.id), ['wardenodyssey']);
  assert.equal(out[2].id, 'warden');
});

test('every exported character has an id, and a jinx names it', () => {
  const sun = { slug: 'tai-yi', name: '太一', team: 'demon', ability: 'x' };
  const b = { slug: 'b', name: 'B', team: 'minion', jinxes: [{ slug: 'tai-yi', name: '太一', text: 't' }] };
  assert.equal(Render.buildSchema(sun).id, 'taiyi');
  Render.setWikiChars(Render.jinxCharIndex([sun, b]).byKey);
  try { assert.equal(Render.schemaJinxId(b.jinxes[0], b), 'taiyi'); } finally { Render.setWikiChars(null); }
  const out = JSON.parse(PageRender.buildPageExport('s', '', '', [sun, b], {}));
  assert.deepEqual(out.slice(1).map(c => c.id), ['taiyi', 'b']);
  assert.equal(out[2].jinxes[0].id, 'taiyi');
});

test('namesakes on one script export apart, in the roster, the night and the jinxes', () => {
  const rows = [
    { slug: 'warden', name: 'Warden', team: 'townsfolk', firstNight: 1 },
    { slug: 'warden-odyssey', name: 'Warden', team: 'townsfolk', firstNight: 2 },
    { slug: 'c', name: 'C', team: 'minion', firstNight: 3, jinxes: [{ slug: 'warden-odyssey', name: 'Warden', text: 't' }] },
    { slug: 'imp', name: 'Imp', team: 'demon' },
    { slug: 'off-imp', id: 'imp', name: 'Imp', team: 'demon', official: true }
  ];
  PageRender.setNightMeta([{ id: 'dusk', firstNight: 0, otherNight: 0 }]);
  try {
    const sc = { nightOrder: { first: ['c', 'warden-odyssey', 'warden'], other: [] } };
    const out = JSON.parse(PageRender.buildPageExport('s', '', '', rows, sc));
    assert.deepEqual(out.slice(1).map(c => c.id || c), ['warden', 'wardenodyssey', 'c', 'imp2', 'imp']);
    assert.deepEqual(out[0].firstNight, ['dusk', 'c', 'wardenodyssey', 'warden']);
    assert.equal(out[3].jinxes[0].id, 'wardenodyssey');
    // The same through a script's own jinx edits.
    const ed = JSON.parse(PageRender.buildPageExport('s', '', '', rows, { jinxEdits: { add: [{ a: 'warden', b: 'warden-odyssey', text: 'u' }] } }));
    assert.deepEqual(ed[1].jinxes, [{ id: 'wardenodyssey', reason: 'u' }]);
  } finally { PageRender.setNightMeta(null); }
  // With no clash, each entry is exactly the character's own export.
  const two = [rows[1], rows[2]];
  const out = JSON.parse(PageRender.buildPageExport('s', '', '', two, {}));
  assert.deepEqual(out.slice(1), two.map(c => JSON.parse(JSON.stringify(Render.buildSchema(c)))));
});

test('sets named in another script are separate groups', () => {
  const setOf = CF.makeSetOf([], []);
  const key = appearsIn => setOf({ slug: 'x', appearsIn }).key;
  assert.notEqual(key('太一'), key('山海'));
  assert.notEqual(key('太一 2'), key('山海 2'));
  assert.equal(key('The Tir-Far Set'), key('the tir far set'));
});

test('small things the browser files say', () => {
  assert.doesNotMatch(Classify.classBadgeHTML('partial'), /filter is on|Hidden/);
  assert.match(Classify.classBadgeHTML('partial'), /title="Unfinished\."/);
  const profile = read('profile.html');
  assert.doesNotMatch(profile, /fetch\('\/api\/me'/);
  assert.match(profile, /PageRender\.thumbSrc\(hit, '\/'\)/);
  // What /search worked out from a partial index goes with it.
  const refresh = read('assets/search-page.js').split('function refresh()')[1].split('function run()')[0];
  for (const v of ['authorCache = {}', 'published = null', 'barType = null']) assert.ok(refresh.includes(v), v);
});

test('an automatic summary carries no heading marks', () => {
  assert.equal(Wiki.autoSummary('== One ==\n**two**\n## Three\n1 == 1', 200), 'One two Three 1 == 1');
});
