// Fancy Scripts' exports. html-to-image copies every computed property it is
// told about onto every node, one at a time, so what it is told about is the
// cost of an export. The pictures themselves are compared in a browser, by
// migration/fancyscripts-browser-test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { realProperties } from '../../assets/fancyscripts/util.js';

const dir = new URL('../../assets/fancyscripts/', import.meta.url);

test('a capture is given every real property and no variables', () => {
  assert.deepEqual(realProperties(['color', '--fg-6b5d49', '-webkit-text-stroke-width', 'font-size', '--maroon']),
    ['color', '-webkit-text-stroke-width', 'font-size']);
});

test('a browser that lists no properties gets the library\'s own list, not an empty one', () => {
  assert.equal(realProperties([]), undefined);
});

test('every capture goes through captureOpts()', async () => {
  let calls = 0;
  for (const name of (await readdir(dir)).filter((n) => n.endsWith('.js'))) {
    const src = await readFile(new URL(name, dir), 'utf8');
    for (const [call] of src.matchAll(/htmlToImage\.to\w+\([^;]*/g)) {
      calls++;
      assert.match(call, /^htmlToImage\.to\w+\(\w+, captureOpts\(/, name + ': ' + call);
    }
  }
  assert.ok(calls >= 6, 'found ' + calls);
});
