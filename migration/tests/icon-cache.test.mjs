/* Icon Forge draws every change twice, quick and then crisp. The two sizes
   used to throw out each other's stages, so turning an icon redid all of it.
   A stand-in canvas counts the work; the pixels themselves are compared in
   migration/tools-browser-test.mjs. */
import test from 'node:test';
import assert from 'node:assert/strict';
import v8 from 'node:v8';
import vm from 'node:vm';

const work = { read: 0, made: [] };
class FakeCanvas {
  constructor() { this.width = this.height = 0; work.made.push(new WeakRef(this)); }
  getContext() {
    const canvas = this;
    return this.ctx ||= new Proxy({ canvas }, {
      get: (o, k) => o[k] ?? (k === 'getImageData'
        ? (x, y, w, h) => { work.read += w * h; return { data: new Uint8ClampedArray(w * h * 4).fill(255) }; }
        : k === 'createImageData' ? (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }) : () => {})
    });
  }
}
globalThis.HTMLCanvasElement = FakeCanvas;
globalThis.document = { createElement: () => new FakeCanvas() };
globalThis.ImageData = class { constructor(w, h) { this.data = new Uint8ClampedArray(w * h * 4); } };
globalThis.DOMPoint = class { constructor(x, y) { this.x = x; this.y = y; } };
globalThis.DOMMatrix = class {
  translate() { return this; } rotate() { return this; } scale() { return this; } inverse() { return this; }
  transformPoint(p) { return p; }
};

const { DEFAULT_OPTIONS, createIconRenderer, renderIcon } = await import('../../assets/iconforge/engine.js');
const SIZE = 60;
const sheet = () => ({ width: 32, height: 32 });
const tex = { color: sheet(), white: sheet() };
const art = () => Object.assign(new FakeCanvas(), { width: 100, height: 100 });
const both = (r, src, o, t = tex) => {
  work.read = 0;
  r.render(src, o, t, SIZE, 1);
  r.render(src, o, t, SIZE, 2);
  return work.read;
};

test('each size keeps its own stages', () => {
  const r = createIconRenderer(), src = art(), o = { ...DEFAULT_OPTIONS };
  assert.ok(both(r, src, o) > 0);
  assert.equal(both(r, src, { ...o, texRotation: 20 }), 0, 'a texture change reads no pixels');
  assert.equal(both(r, src, { ...o, shadowBlur: 3 }), 0, 'nor does a shadow change');
  assert.ok(both(r, src, { ...o, threshold: 90 }) > 0, 'a mask change does');
});

test('turning and mirroring start from the finished icon', () => {
  const r = createIconRenderer(), src = art(), o = { ...DEFAULT_OPTIONS };
  both(r, src, o);
  const before = work.made.length;
  assert.equal(both(r, src, { ...o, rotate: 30, flipH: true }), 0);
  assert.equal(work.made.length - before, 2, 'one canvas for each size');
  assert.equal(r.finished(src, { ...o, rotate: 5 }, tex, SIZE, 2), true);
  assert.equal(r.finished(src, { ...o, shadowBlur: 3 }, tex, SIZE, 2), false);
  assert.equal(r.finished(art(), o, tex, SIZE, 2), false, 'other artwork');
  assert.equal(r.finished(src, o, { ...tex, color2: sheet() }, SIZE, 2), false, 'another texture');
  r.clear();
  assert.equal(r.finished(src, o, tex, SIZE, 2), false);
});

test('the artwork is measured once, not once a size', () => {
  const r = createIconRenderer(), src = art(), o = { ...DEFAULT_OPTIONS, trim: true };
  both(r, src, o);
  const moved = both(r, src, { ...o, padding: 0.2 });
  const plain = createIconRenderer();
  both(plain, src, { ...o, trim: false });
  assert.equal(moved, both(plain, src, { ...o, trim: false, padding: 0.2 }));
});

test('what is held stays within two sizes, and old artwork is let go', async () => {
  v8.setFlagsFromString('--expose-gc');
  const gc = vm.runInNewContext('gc');
  const o = { ...DEFAULT_OPTIONS };
  renderIcon(art(), o, tex, SIZE, 1); // the texture sheets, which are kept for good
  // In crisp canvases (four times a quick one).
  const held = async () => {
    for (let i = 0; i < 3; i++) { await new Promise(done => setTimeout(done, 5)); gc(); }
    return work.made.reduce((n, w) => { const c = w.deref(); return n + (c ? c.width * c.height : 0); }, 0) / (4 * SIZE * SIZE);
  };
  const start = await held();
  const r = createIconRenderer();
  (() => { both(r, art(), o); })();
  const settled = await held() - start;
  assert.ok(settled > 8 && settled < 12, 'settled: ' + settled);
  r.render(art(), o, tex, SIZE, 1);
  const quick = await held() - start;
  assert.ok(quick < 6, 'new artwork, before its crisp pass: ' + quick);
  for (const size of [50, 55, 60]) r.render(art(), o, tex, size, 1);
  const sizes = await held() - start;
  assert.ok(sizes < 5, 'only the last two sizes are kept: ' + sizes);
  r.clear();
  assert.ok(await held() - start < 1);
});
