// Image delivery: the art display copy (media/full/…), banner sizes that are
// never enlarged and a srcset that only claims true widths, the self-hosted
// small official icons, and the thumbnails /jinxes draws.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { fixture } from './worker-fixture.mjs';
import PageRender from '../../assets/render-page.js';
import Render from '../../assets/render.js';
import WikiRender from '../../assets/render-wiki.js';
import NewsRender from '../../assets/render-news.js';

const read = path => readFile(new URL('../../' + path, import.meta.url), 'utf8');
const member = id => ({ headers: { Cookie: 'botc_session=user-' + id } });
function users(f) {
  for (const id of [1, 2, 3]) {
    f.db.prepare("INSERT INTO users(id,username,password_hash) VALUES(?,?,'')").run(id, 'user-' + id);
    f.state.sessions.set('sess:user-' + id, { userId: id, username: 'user-' + id });
  }
}

// Minimal headers that imageDims() reads: a PNG IHDR and a WebP VP8X chunk.
function png(w, h, pad = 900) {
  const b = Buffer.alloc(24 + pad, 1);
  Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]).copy(b, 0);
  b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20);
  return b;
}
function webp(w, h, pad = 900) {
  const b = Buffer.alloc(30 + pad, 0);
  b.write('RIFF', 0); b.writeUInt32LE(22 + pad, 4); b.write('WEBP', 8); b.write('VP8X', 12);
  b.writeUIntLE(w - 1, 24, 3); b.writeUIntLE(h - 1, 27, 3);
  return b;
}

// An R2 stand-in that keeps customMetadata, honours ranged reads and lists.
function r2(f) {
  const objects = new Map(), deleted = [];
  f.env.ART = {
    async head(key) {
      const o = objects.get(key);
      return o ? { etag: o.etag, httpEtag: '"' + o.etag + '"', size: o.body.length, customMetadata: o.meta } : null;
    },
    async get(key, options) {
      const o = objects.get(key); if (!o) return null;
      const body = options && options.range ? o.body.subarray(options.range.offset, options.range.offset + options.range.length) : o.body;
      const md = { size: o.body.length, etag: o.etag, httpEtag: '"' + o.etag + '"', customMetadata: o.meta,
        writeHttpMetadata(h) { h.set('Content-Type', key.endsWith('.webp') ? 'image/webp' : 'image/png'); } };
      return options?.onlyIf?.get?.('If-None-Match') === md.httpEtag ? md : { ...md, body };
    },
    async put(key, bytes, options) {
      const etag = 'etag-' + key.length + '-' + bytes.length + '-' + objects.size;
      objects.set(key, { body: Buffer.from(bytes), etag, meta: (options && options.customMetadata) || {} });
      return { etag };
    },
    async delete(keys) { for (const k of [].concat(keys)) { deleted.push(k); objects.delete(k); } },
    async list({ prefix }) {
      return { truncated: false, objects: [...objects.entries()].filter(([k]) => k.startsWith(prefix))
        .map(([key, o]) => ({ key, size: o.body.length, etag: o.etag, customMetadata: o.meta })) };
    }
  };
  return { objects, deleted, put: (key, body, meta = {}, etag = 'e-' + key) => objects.set(key, { body: Buffer.from(body), etag, meta }) };
}
const upload = (f, id, body) => f.request('/api/upload', { method: 'POST',
  headers: { ...member(id).headers, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const dataUrl = (type, buf) => 'data:' + type + ';base64,' + buf.toString('base64');

test('a srcset only claims widths its copies really have', () => {
  const attrs = (w) => PageRender.responsiveAttrs('', 'scripts/a.png', 'v1', PageRender.TILE_SIZES, w);
  // Unknown width: the three slots as they always were.
  assert.match(attrs(), /320\/scripts\/a\.png\.webp\?v=v1 320w, .*640w, .*1280\/scripts\/a\.png\.webp\?v=v1 1280w"/);
  // A 400px logo: the 320 copy, then the 640 slot at its true 400px — and nothing claims 1280.
  const narrow = attrs({ 'scripts/a.png': 400 });
  assert.match(narrow, /media\/320\/scripts\/a\.png\.webp\?v=v1 320w, assets\/media\/640\/scripts\/a\.png\.webp\?v=v1 400w"/);
  assert.doesNotMatch(narrow, /1280/);
  // A plain number works too; a source wider than every slot lists all three.
  assert.match(attrs(2000), /1280w"/);
  assert.equal((attrs(300).match(/\dw/g) || []).length, 1);
  // An entry for some other image is ignored.
  assert.match(attrs({ 'scripts/other.png': 100 }), /1280w"/);
  assert.match(PageRender.TILE_SIZES, /210px/);
});

test('banner copies are never enlarged, and the page learns its image width', async t => {
  const f = await fixture(); t.after(() => f.finish()); users(f); const art = r2(f);
  f.db.prepare('UPDATE users SET is_admin=1 WHERE id=1').run();
  f.insert('scripts', 'demo', { slug: 'demo', name: 'Demo', author: 'A', logo: 'scripts/demo-logo.png', characters: [] });
  // The original is stored with its width stamped from its own header.
  const original = await upload(f, 1, { key: 'scripts/demo-logo.png', data: dataUrl('image/png', png(400, 120)) });
  assert.equal(original.status, 200);
  const { etag } = await original.json();
  assert.equal(art.objects.get('scripts/demo-logo.png').meta.w, '400');
  // A "640" copy that is 640px wide is an enlargement of a 400px original: refused.
  const big = await upload(f, 1, { key: 'media/640/scripts/demo-logo.png.webp', data: dataUrl('image/webp', webp(640, 192)), sourceETag: etag });
  assert.equal(big.status, 400);
  assert.ok(!art.objects.has('media/640/scripts/demo-logo.png.webp'));
  // At its true 400px it is accepted, carries its width, and the page records the source width.
  const ok = await upload(f, 1, { key: 'media/640/scripts/demo-logo.png.webp', data: dataUrl('image/webp', webp(400, 120)), sourceETag: etag });
  assert.equal(ok.status, 200);
  assert.equal(art.objects.get('media/640/scripts/demo-logo.png.webp').meta.w, '400');
  const row = JSON.parse(f.db.prepare("SELECT data FROM scripts WHERE slug='demo'").get().data);
  assert.deepEqual(row.imageW, { 'scripts/demo-logo.png': 400 });
  // The script page's logo srcset then stops at the true width.
  const html = await (await f.request('/s/demo')).text();
  assert.match(html, /media\/640\/scripts\/demo-logo\.png\.webp\?v=[a-z0-9]+ 400w/);
  assert.doesNotMatch(html, /demo-logo\.png\.webp\?v=[a-z0-9]+ 1280w/);
});

test('a script save measures its own images and ignores a width a client sends', async t => {
  const f = await fixture(); t.after(() => f.finish()); users(f); const art = r2(f);
  f.db.prepare('UPDATE users SET is_admin=1 WHERE id=1').run();
  // Stored before widths were stamped: read off the first bytes instead.
  art.put('scripts/fresh.png', png(900, 300));
  const save = await f.request('/api/script', { method: 'POST',
    headers: { ...member(1).headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ slug: 'fresh', name: 'Fresh', author: 'A', header: 'scripts/fresh.png', characters: [],
      imageW: { 'scripts/fresh.png': 5, 'scripts/elsewhere.png': 99 } }) });
  assert.equal(save.status, 200, await save.clone().text());
  const row = JSON.parse(f.db.prepare("SELECT data FROM scripts WHERE slug='fresh'").get().data);
  assert.deepEqual(row.imageW, { 'scripts/fresh.png': 900 });
});

test('character art has a display copy: bound to its original, standing in until made, retired on replace', async t => {
  const f = await fixture(); t.after(() => f.finish()); users(f); const art = r2(f);
  f.insert('characters', 'hero', { slug: 'hero', name: 'Hero', team: 'townsfolk', ability: 'x', art: 'art/hero.png' });
  f.db.prepare("UPDATE characters SET owner_id=1 WHERE slug='hero'").run();
  art.put('art/hero.png', png(591, 591), { w: '591' }, 'orig-1');
  // HEAD on the art answers its ETag without the picture (art-thumb.js binds the copy to it).
  const head = await f.request('/assets/art/hero.png', { method: 'HEAD' });
  assert.equal(head.status, 200); assert.equal(head.headers.get('ETag'), '"orig-1"');
  // Same permission as the art: the owner may write the copy, a stranger may not; the printable token has one too.
  assert.equal(await f.hooks.uploadSlotDenied(f.env, { userId: 1 }, 'media/full/art/hero.png.webp'), null);
  assert.equal((await f.hooks.uploadSlotDenied(f.env, { userId: 2 }, 'media/full/art/hero.png.webp')).status, 403);
  assert.equal(await f.hooks.uploadSlotDenied(f.env, { userId: 1 }, 'media/full/art/hero-token.png.webp'), null);
  assert.equal((await f.hooks.uploadSlotDenied(f.env, { userId: 2 }, 'media/full/art/hero-token.png.webp')).status, 403);
  // Before it exists, the original stands in — for an hour at a versioned URL, not a year.
  const stand = await f.request('/assets/media/full/art/hero.png.webp?v=a');
  assert.equal(stand.status, 200); assert.equal(stand.headers.get('Cache-Control'), 'public, max-age=3600');
  // The hour over, a browser that holds the original is not sent it again.
  f.cache.clear();
  assert.equal((await f.request('/assets/media/full/art/hero.png.webp?v=a', { headers: { 'If-None-Match': '"orig-1"' } })).status, 304);
  // Made from the current original: served, immutable.
  const made = await upload(f, 1, { key: 'media/full/art/hero.png.webp', data: dataUrl('image/webp', webp(591, 591)), sourceETag: '"orig-1"' });
  assert.equal(made.status, 200);
  const served = await f.request('/assets/media/full/art/hero.png.webp?v=b');
  assert.match(served.headers.get('Cache-Control'), /immutable/);
  assert.equal(served.headers.get('Content-Type'), 'image/webp');
  // Bigger than the original is refused.
  assert.equal((await upload(f, 1, { key: 'media/full/art/hero.png.webp', data: dataUrl('image/webp', webp(800, 800)), sourceETag: '"orig-1"' })).status, 400);
  // Replacing the art retires the thumbnail and the display copy together.
  art.deleted.length = 0;
  assert.equal((await upload(f, 1, { key: 'art/hero.png', data: dataUrl('image/png', png(591, 591)) })).status, 200);
  await Promise.all(f.background);
  assert.ok(art.deleted.includes('thumb/hero.png.webp'));
  assert.ok(art.deleted.includes('media/full/art/hero.png.webp'));
});

test('the printable token: original until its copy is made, listed by the scan only where it is shown', async t => {
  const f = await fixture(); t.after(() => f.finish()); users(f); const art = r2(f);
  f.db.prepare('UPDATE users SET is_admin=1 WHERE id=1').run();
  f.state.sessions.set('sess:user-1', { userId: 1, username: 'user-1', isAdmin: true });
  for (const [slug, tokenArt] of [['shown', true], ['stale', true], ['kept', false]]) {
    const token = 'art/' + slug + '-token.png';
    f.insert('characters', slug, { slug, name: slug, team: 'townsfolk', ability: 'x', token, tokenArt });
    art.put(token, png(950, 947), {}, 'orig-' + slug);
  }
  art.put('media/full/art/stale-token.png.webp', webp(950, 947), { sourceETag: 'an-older-token', w: '950' });
  const type = async slug => (await f.request('/assets/media/full/art/' + slug + '-token.png.webp')).headers.get('Content-Type');
  const scan = async () => (await (await f.request('/api/admin/thumb-missing', member(1))).json()).items.map(it => [it.art, it.thumb, it.display]);
  assert.equal(await type('shown'), 'image/png'); assert.equal(await type('stale'), 'image/png');
  assert.deepEqual((await scan()).sort(), [['art/shown-token.png', false, true], ['art/stale-token.png', false, true]]);
  for (const slug of ['shown', 'stale']) {
    const key = 'media/full/art/' + slug + '-token.png.webp';
    assert.equal((await upload(f, 1, { key, data: dataUrl('image/webp', webp(950, 947)), sourceETag: 'orig-' + slug })).status, 200);
    assert.equal(await type(slug), 'image/webp');
  }
  assert.deepEqual(await scan(), []);
  // A new token retires the copy.
  assert.equal((await upload(f, 1, { key: 'art/shown-token.png', data: dataUrl('image/png', png(950, 947)) })).status, 200);
  await Promise.all(f.background);
  assert.equal(await type('shown'), 'image/png');
});

test('the /c/ emblem draws the display copy; exports keep the original', async t => {
  const f = await fixture(); t.after(() => f.finish());
  f.insert('characters', 'hero', { slug: 'hero', name: 'Hero', team: 'townsfolk', ability: 'x', art: 'art/hero.png',
    artAlt: 'art/hero-alt.png', token: 'art/hero-token.png', tokenArt: true });
  const page = await (await f.request('/c/test-set/hero')).text();
  const imgs = page.match(/<img class="emblem[^>]*>/g);
  assert.equal(imgs.length, 3);
  assert.match(imgs[0], /width="591" height="591"/);
  assert.match(imgs[0], / src="[^"]*assets\/media\/full\/art\/hero\.png\.webp\?v=/);
  assert.match(imgs[0], /fetchpriority="high"/); assert.match(imgs[0], /decoding="async"/);
  assert.match(imgs[1], / data-src="[^"]*assets\/media\/full\/art\/hero-alt\.png\.webp\?v=/);
  assert.doesNotMatch(imgs[1], /fetchpriority/);
  // So does the printable token.
  assert.match(imgs[2], / data-src="[^"]*assets\/media\/full\/art\/hero-token\.png\.webp\?v=/);
  const schema = Render.buildSchema({ slug: 'hero', name: 'Hero', team: 'townsfolk', art: 'art/hero.png', v: 'x' });
  assert.ok(schema.image.every(u => /\/assets\/art\/hero\.png$/.test(u)));
  assert.equal(PageRender.displaySrc({ art: 'art/hero.png', v: 'q' }, ''), 'assets/media/full/art/hero.png.webp?v=q');
  assert.equal(PageRender.displaySrc({ art: 'art/anim.gif' }, ''), 'assets/art/anim.gif');
});

test('official characters are drawn from the small self-hosted icons, with the CDN as fallback', async () => {
  const roles = JSON.parse(await read('assets/roles.json'));
  const files = new Set(await readdir(new URL('../../assets/icons-sm/', import.meta.url)));
  for (const r of roles) assert.ok(files.has(r.id + '.webp'), 'icons-sm/' + r.id + '.webp');
  // A roster row (render-page): the small copy, the CDN image kept for onerror.
  const imp = { slug: 'off-imp', official: true, id: 'imp', name: 'Imp', image: 'https://release.botc.app/x/imp.webp' };
  assert.equal(PageRender.thumbSrc(imp, '../'), '../assets/icons-sm/imp.webp');
  assert.equal(PageRender.thumbFallback(imp), 'https://release.botc.app/x/imp.webp');
  // A jinx target (render.js): the same, and the export URL map is untouched.
  Render.setOfficialIconUrls({ imp: 'https://release.botc.app/x/imp.webp' });
  const t = Render.resolveJinxTarget({ name: 'Imp' }, '../../');
  assert.equal(t.iconSrc, '../../assets/icons-sm/imp.webp');
  assert.equal(t.iconFallback, 'https://release.botc.app/x/imp.webp');
  Render.setOfficialIconUrls(null);
  // Immutable in _headers, like the big ones.
  assert.match(await read('_headers'), /\/assets\/icons-sm\/\*\n  ! Cache-Control\n  Cache-Control: public, max-age=31536000, immutable/);
});

test('/api/jinxes draws versioned thumbnails and small official icons', async t => {
  const f = await fixture(); t.after(() => f.finish());
  f.insert('characters', 'hero', { slug: 'hero', name: 'Hero', team: 'townsfolk', ability: 'x', art: 'art/hero.png',
    jinxes: [{ id: 'imp', reason: 'Rule.' }, { name: 'Remote', reason: 'Rule.' }] });
  f.insert('characters', 'remote', { slug: 'remote', name: 'Remote', team: 'minion', ability: 'x', image: 'https://example.com/r.png' });
  const body = await (await f.request('/api/jinxes')).json();
  const hero = body.nodes.find(n => n.slug === 'hero');
  assert.match(hero.icon, /\/assets\/thumb\/hero\.png\.webp\?v=[a-z0-9]+$/);
  assert.equal(body.nodes.find(n => n.slug === 'remote').icon, 'https://example.com/r.png');
  assert.equal(body.nodes.find(n => n.id === 'o:imp').icon, 'https://botchomebrew.wiki/assets/icons-sm/imp.webp');
});

test('a homebrew page named like an official character does not take its jinxes', async t => {
  const f = await fixture(); t.after(() => f.finish());
  // The live case: a homebrew "Atheist*" whose identity is the official id.
  f.insert('characters', 'atheist', { slug: 'atheist', name: 'Atheist*', team: 'demon', ability: 'x' });
  f.insert('characters', 'actor', { slug: 'actor', name: 'Actor', team: 'townsfolk', ability: 'x',
    jinxes: [{ name: 'Atheist', id: 'atheist', text: 'Rule.' }, { name: 'Atheist*', slug: 'atheist', text: 'Picked.' }] });
  const body = await (await f.request('/api/jinxes')).json();
  const ab = e => [e.a, e.b].sort().join(' ');
  assert.deepEqual(body.edges.map(ab).sort(), ['c:actor c:atheist', 'c:actor o:atheist']);
  assert.equal(body.edges.find(e => e.b === 'o:atheist' || e.a === 'o:atheist').text, 'Rule.');
  // A script holding both pages pairs only the one the picker named.
  Render.setOfficialNames({ atheist: 'Atheist' });
  t.after(() => Render.setOfficialNames(null));
  const actor = { slug: 'actor', name: 'Actor', jinxes: [{ name: 'Atheist', id: 'atheist', text: 'Rule.' }] };
  assert.equal(Render.findScriptJinxes([actor, { slug: 'atheist', name: 'Atheist*' }]).length, 0);
});

test('no official character can lose its jinxes to a homebrew page', async t => {
  const f = await fixture(); t.after(() => f.finish());
  // Every official id gets a homebrew page squatting on it (identity = the
  // id, name = the official name), and one host jinxed with each by id and
  // by name. Not one edge may land on a homebrew page.
  const roles = JSON.parse(await read('assets/roles.json')).filter(r => r && r.id && r.name);
  const jinxes = [];
  for (const r of roles) {
    const slug = Render.slugId(r.id);
    f.insert('characters', slug, { slug, name: r.name + '*', team: 'demon', ability: 'x' });
    jinxes.push({ id: r.id, name: r.name, text: 'By id.' }, { name: r.name, text: 'By name.' });
  }
  f.insert('characters', 'host-x', { slug: 'host-x', name: 'Host X', team: 'townsfolk', ability: 'x', jinxes });
  const body = await (await f.request('/api/jinxes')).json();
  const stolen = body.edges.filter(e => [e.a, e.b].some(n => n.startsWith('c:') && n !== 'c:host-x'));
  assert.deepEqual(stolen, []);
  assert.equal(body.edges.length, roles.length * 2);
});

test('no static page still loads the 64 KB parchment JPEG', async () => {
  for (const file of await readdir(new URL('../../', import.meta.url))) {
    if (!file.endsWith('.html')) continue;
    assert.doesNotMatch(await read(file), /parchment\.jpg/, file);
  }
});

test('the backfill scan lists missing or stale display copies and enlarged banner sizes', async t => {
  const f = await fixture(); t.after(() => f.finish()); users(f); const art = r2(f);
  f.db.prepare('UPDATE users SET is_admin=1 WHERE id=1').run();
  f.state.sessions.set('sess:user-1', { userId: 1, username: 'user-1', isAdmin: true });
  for (const slug of ['done', 'stale', 'none']) {
    f.insert('characters', slug, { slug, name: slug, team: 'townsfolk', ability: 'x', art: 'art/' + slug + '.png' });
    art.put('art/' + slug + '.png', png(591, 591), {}, 'orig-' + slug);
    art.put('thumb/' + slug + '.png.webp', webp(192, 192));
  }
  art.put('media/full/art/done.png.webp', webp(591, 591), { sourceETag: 'orig-done', w: '591' });
  art.put('media/full/art/stale.png.webp', webp(591, 591), { sourceETag: 'an-older-original', w: '591' });
  f.insert('scripts', 'old', { slug: 'old', name: 'Old', logo: 'scripts/old.png', imageW: { 'scripts/old.png': 400 } });
  art.put('scripts/old.png', png(400, 100), {}, 'orig-old');
  // Made before the no-enlarging rule: no `w` on them, so they are remade.
  for (const w of [320, 640, 1280]) art.put('media/' + w + '/scripts/old.png.webp', webp(w, 100), { sourceETag: 'orig-old' });
  const scan = await (await f.request('/api/admin/thumb-missing', member(1))).json();
  assert.equal(scan.ok, true, JSON.stringify(scan));
  const by = Object.fromEntries(scan.items.map(it => [it.slug, it]));
  assert.ok(!by.done, 'a current display copy is not listed');
  assert.equal(by.stale.display, true); assert.equal(by.stale.thumb, false);
  assert.equal(by.none.display, true);
  assert.equal(by.old.media, true);
  assert.equal(scan.displays, 1);
});

function prose(f, table, slug, data) {
  const parent = table === 'pages' ? { parent_type: 'script', parent_slug: 'set' } : {};
  const row = { slug, title: data.title, owner_id: 1, data: JSON.stringify(data), status: 'published', ...parent };
  f.db.prepare(`INSERT INTO ${table}(${Object.keys(row)}) VALUES(${Object.keys(row).map(() => '?')})`).run(...Object.values(row));
}
const bg = 'scripts/demo-bg.png', bgCopy = 'media/full/scripts/demo-bg.png.webp';

test('a page background is drawn from its WebP copy, unless its own pixels set the size', () => {
  const url = theme => /url\("([^"]+)"\)/.exec(PageRender.themeAttrs(theme).style)[1];
  for (const base of ['scripts/a', 'collections/a', 'pages/a', 'news/a']) {
    assert.equal(url({ background: base + '-bg.png' }), '/assets/media/full/' + base + '-bg.png.webp');
  }
  for (const bgFit of ['cover', 'contain', 'stretch']) assert.equal(url({ background: bg, bgFit }), '/assets/' + bgCopy);
  for (const bgFit of ['tile', 'center']) assert.equal(url({ background: bg, bgFit }), '/assets/' + bg);
  // Already WebP, or a creator page's or a gallery's JPEG: as it was.
  for (const own of ['scripts/a-bg.webp', 'avatars/u1-bg.jpg', 'starlit/page-bg.jpg']) assert.equal(url({ background: own }), '/assets/' + own);
  // The official app's JSON keeps the original.
  const json = String(PageRender.buildPageExport('Demo', '', '', [], { theme: { background: bg } }));
  assert.match(json, /\/assets\/scripts\/demo-bg\.png"/);
  assert.doesNotMatch(json, /media\/full/);
});

test('wiki page banners and news pictures are drawn from their WebP copies', () => {
  const banner = header => /wiki-banner" src="([^"]*)"/.exec(WikiRender.renderWikiPage({ title: 'T', body: 'x', header }, { linkRoot: '../' }))[1];
  assert.equal(banner('pages/a-header.png'), '../assets/media/full/pages/a-header.png.webp');
  assert.equal(banner('assets/pages/a-header.jpg'), '../assets/media/full/pages/a-header.jpg.webp');
  assert.equal(banner('pages/a.gif'), '../assets/pages/a.gif');
  assert.equal(banner('https://x.test/assets/pages/a.png'), 'https://x.test/assets/pages/a.png');
  const hero = image => /news-hero" src="([^"]*)"/.exec(NewsRender.renderArticle({ title: 'T', body: 'x', image }, { linkRoot: '../' }))[1];
  assert.equal(hero('news/a.png'), '../assets/media/full/news/a.png.webp');
  assert.equal(hero('news/a.gif'), '../assets/news/a.gif');
  assert.equal(hero('https://x.test/a.png'), 'https://x.test/a.png');
});

test('the background copy: original until made, same permission, bound to its original', async t => {
  const f = await fixture(); t.after(() => f.finish()); users(f); const art = r2(f);
  f.insert('scripts', 'demo', { slug: 'demo', name: 'Demo', theme: { background: bg } });
  f.db.prepare("UPDATE scripts SET owner_id=1 WHERE slug='demo'").run();
  art.put(bg, png(1600, 900), {}, 'bg-1');
  assert.match(await (await f.request('/s/demo')).text(), /url\((?:"|&quot;)\/assets\/media\/full\/scripts\/demo-bg\.png\.webp/);
  const get = () => f.request('/assets/' + bgCopy);
  const type = async () => { const r = await get(); assert.equal(r.status, 200); assert.match(r.headers.get('Cache-Control'), /no-cache/); return r.headers.get('Content-Type'); };
  assert.equal(await type(), 'image/png');
  const copy = { key: bgCopy, data: dataUrl('image/webp', webp(1600, 900)), sourceETag: 'bg-1' };
  assert.equal((await upload(f, 2, copy)).status, 403);
  assert.equal((await upload(f, 1, { ...copy, sourceETag: 'older' })).status, 409);
  assert.equal(await type(), 'image/png');
  assert.equal((await upload(f, 1, copy)).status, 200);
  assert.equal(await type(), 'image/webp');
  // The original replaced: the copy is retired, and even one left behind is not served.
  const left = art.objects.get(bgCopy);
  assert.equal((await upload(f, 1, { key: bg, data: dataUrl('image/png', png(1600, 900)) })).status, 200);
  await Promise.all(f.background);
  assert.ok(!art.objects.has(bgCopy));
  art.objects.set(bgCopy, left);
  assert.equal(await type(), 'image/png');
});

test('copies of wiki page and news pictures: the page owner, and admins only', async t => {
  const f = await fixture(); t.after(() => f.finish()); users(f); const art = r2(f);
  const denied = async (userId, key, isAdmin) => { const r = await f.hooks.uploadSlotDenied(f.env, { userId, isAdmin }, key); return r && r.status; };
  f.insert('scripts', 'set', { slug: 'set', name: 'Set' });
  await denied(1, 'pages/none.png');   // makes the table
  prose(f, 'pages', 'rules', { title: 'Rules' });
  art.put('pages/rules-header.png', png(1400, 900), { owner: '1' }, 'p-1');
  art.put('news/big.png', png(1400, 900), { owner: '3' }, 'n-1');
  const page = 'media/full/pages/rules-header.png.webp', news = 'media/full/news/big.png.webp';
  assert.equal(await denied(1, page), null);
  assert.equal(await denied(2, page), 403);
  assert.equal(await denied(1, news), 403);
  assert.equal(await denied(3, news, true), null);
  for (const bad of ['media/full/pages/a.gif.webp', 'media/full/tokens/a.png.webp', 'media/full/avatars/u1-bg.jpg.webp', 'media/320/pages/a.png.webp', 'media/full/pages/../art/a.png.webp']) {
    assert.equal(await denied(1, bad, true), 400, bad);
  }
});

test('the backfill scan lists backgrounds, banners and news pictures with no current copy', async t => {
  const f = await fixture(); t.after(() => f.finish()); users(f); const art = r2(f);
  f.db.prepare('UPDATE users SET is_admin=1 WHERE id=1').run();
  f.state.sessions.set('sess:user-1', { userId: 1, username: 'user-1', isAdmin: true });
  const scan = async () => (await (await f.request('/api/admin/thumb-missing', member(1))).json()).items;
  await scan();
  const add = (slug, theme) => { f.insert('scripts', slug, { slug, name: slug, theme: { background: 'scripts/' + slug + '-bg.png', ...theme } }); art.put('scripts/' + slug + '-bg.png', png(1600, 900), {}, slug); };
  const copied = (key, sourceETag) => art.put('media/full/' + key + '.webp', webp(1600, 900), { sourceETag, w: '1600' });
  add('none'); add('done'); add('stale'); add('tiled', { bgFit: 'tile' });
  copied('scripts/done-bg.png', 'done'); copied('scripts/stale-bg.png', 'an-older-one');
  prose(f, 'pages', 'rules', { title: 'Rules', header: 'pages/rules-header.png' });
  prose(f, 'news', 'big', { title: 'Big', image: 'news/big.png' });
  prose(f, 'news', 'moving', { title: 'Moving', image: 'news/moving.gif' });
  const items = await scan();
  assert.deepEqual(items.map(it => it.art).sort(), ['news/big.png', 'pages/rules-header.png', 'scripts/none-bg.png', 'scripts/stale-bg.png']);
  // What the dashboard passes to ArtThumb: the one full-size copy, no thumbnail, no banner sizes.
  for (const it of items) { assert.equal(it.thumb, false); assert.equal(it.display, true); assert.ok(!it.media); }
  copied('news/big.png', ''); copied('pages/rules-header.png', ''); copied('scripts/none-bg.png', 'none'); copied('scripts/stale-bg.png', 'stale');
  assert.deepEqual(await scan(), []);
});
