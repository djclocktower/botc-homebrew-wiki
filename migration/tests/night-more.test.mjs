// A character that acts more than once a night (`nightMore`), and the night
// numbers the official script tool is given.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { fixture } from './worker-fixture.mjs';
import { setOfficialRoster, parseScript, nightLists, deriveScript } from '../../assets/fancyscripts/script.js';

const require = createRequire(import.meta.url);
const Render = require('../../assets/render.js');
const PageRender = require('../../assets/render-page.js');
PageRender.init(Render);
const night = JSON.parse(readFileSync(new URL('../../assets/night-order.json', import.meta.url)));
const roles = JSON.parse(readFileSync(new URL('../../assets/roles.json', import.meta.url)));

const char = (slug, on, more) => ({ slug, name: slug, team: 'demon', ability: 'x', otherNight: on, otherNightReminder: slug + ' acts.', ...more });
const possessed = char('possessed', 40.934, { nightMore: [{ night: 'other', at: 9998.7, text: 'Switch the characters.' }] });
const infected = char('infected', 0.8326), tarot = char('tarot', 9998.8115), empath = char('second', 75.5);
const roster = [possessed, infected, tarot, empath];
const withMeta = fn => { PageRender.setNightMeta(night.meta); try { return fn(); } finally { PageRender.setNightMeta(null); } };

/* What the official tool does with a file that has no order of its own:
   every number against its own list, where dusk is 1 and dawn 98 (78). */
const DAWN = { firstNight: 78, otherNight: 98 };
test('after dusk and before dawn are on the right side of both in the official tool', () => {
  for (const key of ['firstNight', 'otherNight']) {
    const own = [0.1, 0.8326, 1, 1.2, 1.9999, 2, 40.5, DAWN[key] - 1, DAWN[key], 150, 9000, 9997.9, 9998, 9998.1, 9998.9999];
    const out = own.map(n => Render.exportNight(n, key));
    out.forEach((n, i) => {
      assert.ok(n > 1 && n < DAWN[key], own[i] + ' became ' + n);
      if (i) assert.ok(n > out[i - 1], 'the order is kept at ' + own[i]);
    });
    assert.equal(Render.exportNight(40.934, key), 40.934);
    assert.equal(Render.exportNight(0, key), 0);
    assert.equal(Render.exportNight(9999.5, key), 9999.5); // after dawn stays after dawn
  }
  // An official character written out in full keeps its number.
  assert.equal(Render.buildSchema({ slug: 'off-leviathan', id: 'leviathan', name: 'Leviathan', official: true, otherNight: 99 }).otherNight, 99);
  // The wiki's own lists still go by the page's number.
  withMeta(() => assert.deepEqual(PageRender.nightItems([infected, tarot]).other.map(i => [i.k, i.n]),
    [['@dusk', 0], ['infected', 0.8326], ['tarot', 9998.8115], ['@dawn', 9999]]));
});

test('the shape: capped, cleaned, nothing else kept', () => {
  assert.deepEqual(Render.nightMore({ nightMore: [null, 3, { at: 0, text: 'x' }, { at: '12.5', night: 'day', text: ' a ', evil: 1 }, { at: 3, night: 'first' }] }),
    [{ night: 'other', at: 12.5, text: 'a' }, { night: 'first', at: 3, text: '' }]);
  assert.equal(Render.nightMore({ nightMore: Array(20).fill({ at: 1 }) }).length, 6);
  assert.deepEqual(Render.nightMore({ nightMore: 'x' }), []);
});

test('a second action is a row of its own, and can be arranged', () => withMeta(() => {
  const keys = order => PageRender.nightItems(roster, order).other.map(i => i.k);
  assert.deepEqual(keys(), ['@dusk', 'infected', 'possessed', 'second', 'possessed#2', 'tarot', '@dawn']);
  assert.deepEqual(keys({ other: ['possessed#2', 'infected', 'possessed'] }).filter(k => /poss|inf/.test(k)), ['possessed#2', 'infected', 'possessed']);
  const html = PageRender.renderScriptPage({ slug: 's', name: 'S', characters: roster.map(c => c.slug) }, roster, { linkRoot: '' });
  assert.match(html, /Switch the characters\./);
}));

test('a downloaded file lists it twice, with both reminders and no field the schema refuses', () => withMeta(() => {
  const [meta, first] = JSON.parse(PageRender.buildPageExport('S', '', '', roster, {}));
  assert.deepEqual(meta.otherNight, ['dusk', 'infected', 'possessed', 'second', 'possessed', 'tarot', 'dawn']);
  assert.equal(first.otherNightReminder, 'possessed acts. Switch the characters.');
  assert.equal(first.nightMore, undefined);
  // Nobody acting twice and nothing arranged: no order is written, as before.
  assert.equal(JSON.parse(PageRender.buildPageExport('S', '', '', [infected], {}))[0].otherNight, undefined);
  // Read back, the second mention is the second action.
  assert.deepEqual(PageRender.nightKeys(['@dusk', 'a', 'b', 'a', 'a']), ['@dusk', 'a', 'b', 'a#2', 'a#3']);
  // Only a later action: it is the one the schema carries.
  const late = Render.buildSchema(char('late', 0, { otherNightReminder: '', nightMore: [{ night: 'other', at: 50, text: 'Now.' }] }));
  assert.deepEqual([late.otherNight, late.otherNightReminder], [50, 'Now.']);
}));

test('Fancy Scripts prints both steps, each with its own reminder', () => withMeta(() => {
  setOfficialRoster(roles, null, night);
  const one = ['possessed', 'possessed acts.'], two = ['possessed#2', 'Switch the characters.'];
  for (const [sc, want] of [[{}, [one, two]], [{ nightOrder: { other: ['possessed#2', 'possessed'] } }, [two, one]]]) {
    const file = JSON.parse(PageRender.buildPageExport('S', '', '', roster, sc, { nightMore: true }));
    const rows = nightLists(deriveScript(parseScript(file), {})).other.filter(r => /^possessed/.test(r.id));
    assert.deepEqual(rows.map(r => [r.id, r.text]), want);
  }
  const rows = nightLists(deriveScript(parseScript(JSON.parse(PageRender.buildPageExport('S', '', '', roster, {}, { nightMore: true }))), {})).other;
  assert.deepEqual(rows.map(r => r.id), ['dusk', 'infected', 'possessed', 'second', 'possessed#2', 'tarot', 'dawn']);
}));

test('a save cleans it, and the file for Fancy Scripts is the only one that carries it', async t => {
  const f = await fixture();
  t.after(() => f.finish());
  f.db.prepare("INSERT INTO users(id,username,password_hash) VALUES(1,'user-1','')").run();
  f.state.sessions.set('sess:user-1', { userId: 1, username: 'user-1' });
  const headers = { Cookie: 'botc_session=user-1', 'Content-Type': 'application/json' };
  const post = (path, body) => f.request(path, { method: 'POST', headers, body: JSON.stringify(body) });
  const data = () => JSON.parse(f.db.prepare("SELECT data FROM characters WHERE slug='twice'").get().data);
  const page = { slug: 'twice', name: 'Twice', team: 'demon', ability: 'Each night*, x.', status: 'published',
    art: 'art/twice.png', image: 'https://botchomebrew.wiki/assets/art/twice.png', otherNight: 40, otherNightReminder: 'One.' };
  assert.equal((await post('/api/character', { ...page, nightMore: [{ night: 'other', at: 60, text: 'Two.', x: 1 }, 'junk'] })).status, 200);
  assert.deepEqual(data().nightMore, [{ night: 'other', at: 60, text: 'Two.' }]);
  assert.equal((await post('/api/script', { slug: 'sc', name: 'Sc', author: 'A', status: 'published', characters: ['twice'], nightOrder: { other: ['twice#2', 'twice'] } })).status, 200);
  const file = async q => (await (await f.request('/api/page-json?type=script&slug=sc' + q, { headers })).json());
  const plainFile = await file(''), ours = await file('&nights=1');
  assert.equal(plainFile[1].nightMore, undefined);
  assert.equal(plainFile[1].otherNightReminder, 'One. Two.');
  assert.deepEqual(ours[1].nightMore, [{ night: 'other', at: 60, text: 'Two.' }]);
  assert.deepEqual(ours[0].otherNight.filter(i => /twice/.test(i)), ['twice#2', 'twice']);
  assert.equal((await post('/api/character', { ...page, nightMore: [] })).status, 200);
  assert.equal('nightMore' in data(), false);
});
