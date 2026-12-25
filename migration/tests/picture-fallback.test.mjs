// A picture whose stand-in also fails must stop there. An onerror that sets a
// new src without first clearing itself fires again for the stand-in, sets the
// same src again, and asks the server for it without end, about 48 times a
// second from one open tab.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';

const root = new URL('../../', import.meta.url);
const SEALED = /(^|\/)(vendor|minipaint|pyodide|ocr|immutable)\//;
const list = (dir, deep) => readdirSync(new URL(dir || './', root), { withFileTypes: true }).flatMap((e) =>
  e.isDirectory() ? (deep ? list(dir + e.name + '/', true) : [])
    : /\.(html|js|mjs)$/.test(e.name) ? [dir + e.name] : []);
const files = [...list('', false), ...list('assets/', true), ...list('worker/', true), ...list('characters/', true)].filter((f) => !SEALED.test(f));

// Every onerror="..." that asks for another picture, as `file: handler`.
function handlers(text) {
  return [...text.matchAll(/onerror=\\?"((?:[^"\\]|\\[^"])*)/g)].map((m) => m[1]).filter((h) => /\.src\s*=/.test(h));
}
// Cleared before the new src, or a one-time address (data-fb) that is taken off as it is used.
const stops = (h) => /^this\.onerror=null;/.test(h) || /^if\(this\.dataset\.fb\)\{this\.src=this\.dataset\.fb;this\.removeAttribute\(/.test(h);

test('a stand-in picture that also fails is never asked for again', () => {
  let seen = 0;
  const endless = [];
  for (const f of files) {
    const text = readFileSync(new URL(f, root), 'utf8');
    for (const h of handlers(text)) { seen++; if (!stops(h)) endless.push(f + ': ' + h); }
    // The same mistake written in script: img.onerror = function () { img.src = ... } with no condition.
    for (const m of text.matchAll(/(\w+)\.onerror\s*=\s*(?:function\s*\(\w*\)|\(?\w*\)?\s*=>)\s*\{([^{}]*)\}/g)) {
      if (new RegExp('\\b(?:this|' + m[1] + ')\\.src\\s*=').test(m[2]) && !/onerror\s*=\s*null|\bif\s*\(/.test(m[2])) endless.push(f + ': ' + m[0]);
    }
  }
  assert.ok(seen > 20, 'the search found the handlers it is meant to check (' + seen + ')');
  assert.deepEqual(endless, []);
});
