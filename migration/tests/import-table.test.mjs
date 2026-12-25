// Mass Import's table: a tap on one character redraws that character's row and
// no other, and the table always ends up the same as drawing all of it.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';

const html = await readFile(new URL('../../mass-upload.html', import.meta.url), 'utf8');
const cut = (from, to) => { const i = html.indexOf(from), j = html.indexOf(to, i); assert.ok(i >= 0 && j > i, from); return html.slice(i, j); };

function table(n) {
  const wrote = { whole: 0, rows: [] }, pick = { value: 'Poison' };
  let shown = [];
  const body = {
    get rows() { return shown.map((h, i) => ({ set outerHTML(v) { shown[i] = v; wrote.rows.push(i); } })); },
    set innerHTML(v) { wrote.whole++; shown = v.match(/<tr[\s\S]*?<\/tr>/g) || []; }
  };
  const nothing = {};
  const context = vm.createContext({ $: id => (id === 'rows' ? body : id === 't-pick' ? pick : nothing),
    I: { nameKey: x => x }, wiki: {}, tags: {}, rows: [], drawJinx() {} });
  vm.runInContext(cut('    function esc(s)', '    function say(') + cut('    function rowTags(r)', '    function byId('), context);
  const fill = (count, name = 'C') => {
    context.rows = Array.from({ length: count }, (_, i) => ({ id: 'c' + i, name: name + i, team: 'minion', kind: 'new', base: 'update', target: 't' + i, include: true, entry: { image: 'x' } }));
    context.tags = {};
  };
  fill(n);
  return { context, fill, pick, wrote,
    // Draws, and answers which rows were put on the page.
    draw() {
      wrote.whole = 0; wrote.rows = [];
      context.draw();
      const got = shown.slice();
      vm.runInContext('drawn = [];', context);
      const keep = wrote.whole ? 'whole' : wrote.rows.slice();
      context.draw();   // nothing remembered: every row again
      assert.deepEqual(got, shown, 'the same table as drawing all of it');
      return keep;
    } };
}

test('mass import: only the characters that changed are redrawn', () => {
  const t = table(200), rows = () => t.context.rows;
  assert.equal(t.draw(), 'whole');
  assert.deepEqual(t.draw(), []);
  t.context.tags.c7 = ['Poison'];
  assert.deepEqual(t.draw(), [7], 'a tag tapped on');
  t.context.tags.c7 = [];
  assert.deepEqual(t.draw(), [7], 'and off');
  rows()[3].include = false;
  rows()[4].kind = 'existing';
  rows()[5].linkArt = true;
  assert.deepEqual(t.draw(), [3, 4, 5], 'left out, page already here, linked icon');
  // Suggested tags that arrived while nobody was looking.
  t.context.tags.c20 = ['Death']; t.context.tags.c21 = ['Setup']; t.context.tags.c9 = ['Poison'];
  assert.deepEqual(t.draw(), [9, 20, 21]);
  rows()[30].done = true; rows()[30].state = 'ok'; rows()[30].stateHtml = 'done';
  assert.deepEqual(t.draw(), [30], 'imported');
  t.pick.value = 'Death';
  assert.equal(t.draw().length, 199, 'another tag to pick: every row with a page');
});

test('mass import: another file draws the whole table, or every row that differs', () => {
  const t = table(20);
  t.draw();
  t.fill(12);
  assert.equal(t.draw(), 'whole');
  t.fill(12, 'Other');
  assert.equal(t.draw().length, 12);
});
