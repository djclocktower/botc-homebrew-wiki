/* Lists that draw a character at 30-40px ask for the 192px thumbnail, never
   the full-size art. */
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const PageRender = require('../../assets/render-page.js');
const read = p => readFile(new URL('../../' + p, import.meta.url), 'utf8');

const B = 'https://botchomebrew.wiki/';
const CDN = 'https://release.botc.app/resources/characters/tb/imp.webp';
const CHARS = [
  { slug: 'warden', name: 'Warden', art: 'art/warden.png', v: 'abc123' },
  { slug: 'new', name: 'New', art: 'art/new.png' },
  { slug: 'nested', name: 'Nested', art: 'tokens/x.png', v: 'b' },
  { slug: 'remote', name: 'Remote', image: 'https://example.com/a.png', v: 'c' }
];

async function roster(chars, roles) {
  const window = { SITE_ROOT: B };
  vm.runInNewContext(await read('assets/jinx-picker.js'), {
    window, fetch: async u => ({ json: async () => (/roles\.json/.test(u) ? roles : chars) })
  });
  return window.loadJinxRoster();
}

test('the jinx picker draws the same small picture as every other list', async () => {
  const out = await roster(CHARS, [{ id: 'imp', name: 'Imp', team: 'demon', image: CDN }]);
  assert.equal(out[0].icon, B + 'assets/icons-sm/imp.webp');
  assert.equal(out[0].fb, CDN);
  assert.equal(out[1].icon, B + 'assets/thumb/warden.png.webp?v=abc123');
  CHARS.forEach((c, i) => assert.equal(out[i + 1].icon, PageRender.thumbSrc(c, B), c.slug));
});

test('a small official copy that will not load falls back once, then hides', async () => {
  const src = await read('assets/jinx-picker.js');
  const onerror = src.match(/' onerror="([\s\S]*?)">'/)[1].replace(/' \+\s*'/g, '').replace(/\\'/g, "'");
  const img = { dataset: { fb: CDN }, style: {}, src: 'small', removeAttribute() { delete this.dataset.fb; } };
  const fail = new Function(onerror);
  fail.call(img);
  assert.equal(img.src, CDN);
  assert.equal(img.style.visibility, undefined);
  fail.call(img);
  assert.equal(img.style.visibility, 'hidden');
});

test('the collection editor and the 404 page draw thumbnails too', async () => {
  const coll = await read('publish-collection.html');
  assert.equal(coll.match(/class="pc-member-thumb"/g).length, coll.match(/PageRender\.thumbSrc\(c, ''\)/g).length);
  assert.doesNotMatch(coll, /'assets\/' \+ c\.art/);
  assert.match(await read('404.html'), /'\/assets\/thumb\/' \+ c\.art\.slice\(4\) \+ '\.webp' \+ \(c\.v/);
});
