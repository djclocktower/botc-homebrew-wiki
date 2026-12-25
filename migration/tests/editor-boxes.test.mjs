// Fitting many text boxes to their text at once (BotcData.fitAll). Each test
// counts how often the page has to be laid out, which is what froze an editor
// with a hundred jinxes, on a stand-in page that has only boxes in rows.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';

const read = path => readFile(new URL('../../' + path, import.meta.url), 'utf8');

/* A column of rows, one box each. A style write makes the layout stale; a
   measurement of a stale page is one layout. */
async function page(texts, scrollY = 0) {
  const state = { layouts: 0, stale: true, shown: true };
  const flush = () => { if (state.stale) { state.layouts++; state.stale = false; } };
  const style = () => new Proxy({}, { set(o, k, v) { if (o[k] !== v) state.stale = true; o[k] = v; return true; } });
  const px = v => (v && v !== 'auto' ? parseFloat(v) : 0);
  const rows = texts.map((text, i) => {
    const box = { tagName: 'TEXTAREA', style: style(), text, classList: { contains: c => c === 'no-autosize' && text === 'opt-out' } };
    const tall = () => (box.style.height === 'auto' || !box.style.height ? 20 : px(box.style.height));
    const row = { style: style(), height: () => (state.shown ? Math.max(tall(), px(row.style.minHeight)) : 0) };
    Object.defineProperty(row, 'offsetHeight', { get() { flush(); return row.height(); } });
    row.getBoundingClientRect = () => {
      flush();
      const top = rows.slice(0, i).reduce((n, b) => n + b.parentNode.height(), 0) - win.y;
      return { top, height: row.height(), bottom: top + row.height() };
    };
    Object.defineProperty(box, 'scrollHeight', { get() { flush(); return state.shown ? box.text.length * 10 : 0; } });
    box.parentNode = row;
    return box;
  });
  const win = { y: scrollY, scrollTo(x, y) { win.y = y; } };
  Object.defineProperty(win, 'scrollY', { get() { flush(); return win.y; } });
  const code = await read('assets/data.js');
  const cut = (from, to) => code.slice(code.indexOf(from), code.indexOf(to, code.indexOf(from)));
  const document = { documentElement: { style: {} }, readyState: 'complete', querySelectorAll: () => rows, addEventListener() {} };
  const context = vm.createContext({ window: win, document });
  vm.runInContext(cut('  function fitHeight', '  /* The official characters') + cut('  function jumpTo', '  window.BotcData') +
    '; var BotcData = { fitHeight, fitAll };', context);
  return { rows, state, win, context, row: i => rows[i].parentNode };
}
const long = n => Array.from({ length: n }, (_, i) => 'x'.repeat(3 + i % 9));

test('fitting 200 boxes lays the page out a fixed number of times', async () => {
  const p = await page(long(200));
  p.context.BotcData.fitAll(p.rows, ta => ta.scrollHeight);
  assert.ok(p.state.layouts <= 3, p.state.layouts + ' layouts');
  p.rows.forEach(ta => assert.equal(ta.style.height, ta.text.length * 10 + 'px'));
  p.rows.forEach(ta => assert.equal(ta.parentNode.style.minHeight, ''));
});

test('the row on screen stays where it was when boxes above it change', async () => {
  const p = await page(long(100));
  p.context.BotcData.fitAll(p.rows, ta => ta.scrollHeight);
  p.win.y = p.row(50).getBoundingClientRect().top - 7;
  p.rows[10].text += 'grown'; p.rows[60].text += 'grown';
  p.context.BotcData.fitAll(p.rows, ta => ta.scrollHeight);
  assert.equal(p.row(50).getBoundingClientRect().top, 7);
});

test('boxes in a closed panel take the size asked for and move nothing', async () => {
  const p = await page(long(20), 400);
  p.state.shown = false;
  p.context.BotcData.fitAll(p.rows, ta => Math.max(ta.scrollHeight, 44));
  p.rows.forEach(ta => assert.equal(ta.style.height, '44px'));
  assert.equal(p.win.y, 400);
  p.context.BotcData.fitAll([], () => 0);   // no boxes at all
});

test('site.js and the character form fit every box together', async () => {
  const site = await read('assets/site.js');
  let p = await page([...long(80), 'opt-out']);
  const own = site.slice(site.lastIndexOf('(function () {', site.indexOf('window.autosizeTextareas = fitAll')));
  vm.runInContext(own.slice(0, own.indexOf('})();') + 5), p.context);
  assert.ok(p.state.layouts <= 3, p.state.layouts + ' layouts');
  assert.equal(p.rows[0].style.height, '32px');
  assert.equal(p.rows[80].style.height, undefined);

  const form = await read('assets/redesign-create.js');
  p = await page(long(80));
  vm.runInContext(form.slice(form.indexOf('  function grow(ta)'), form.indexOf('  window.growAllTextareas')) + '; growAll();', p.context);
  assert.ok(p.state.layouts <= 3, p.state.layouts + ' layouts');
  assert.equal(p.rows[0].style.height, '44px');
  assert.equal(p.rows[8].style.height, '110px');
});

test('both character editors add a list of jinxes, then measure and check once', async () => {
  for (const file of ['create.html', 'edit.html']) {
    const html = await read(file);
    const from = html.indexOf('function addJinxes('), body = html.slice(from, html.indexOf("$('addjinx')", from));
    const seen = { rows: [], fit: 0, check: 0 };
    const context = vm.createContext({ $: id => id, normalizeJinx: j => j, addJinx: (...a) => seen.rows.push(a),
      autoExpandAll: () => seen.fit++, window: { checkJinxConflicts: () => seen.check++ }, checkJinxConflicts() {} });
    vm.runInContext(body, context);
    context.addJinxes(Array.from({ length: 50 }, (_, i) => ({ name: 'N' + i })));
    assert.equal(seen.rows.length, 50);
    assert.ok(seen.rows.every(a => a[5] === true), file + ': a row in a list must not measure itself');
    assert.deepEqual([seen.fit, seen.check], [1, 1]);
    seen.rows = [];
    context.addJinxes([]);
    assert.deepEqual(seen.rows, [[]], 'no jinxes leaves one empty row');
    // The gates in addJinx itself, and the form's own first fit.
    assert.match(html, /if \(!many\) autoExpand\(ta\)/);
    assert.match(html, /if \(!many && window\.checkJinxConflicts\)/);
assert.match(html, /\n    autoExpandAll\(document\);/);
  }
});
