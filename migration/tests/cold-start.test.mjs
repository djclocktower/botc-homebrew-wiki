// V8 compiles a function whole the first time it is called. The Worker's
// routes were one function, so the first request of a new isolate compiled all
// of them, whatever it asked for. This counts the bytecode instead of timing it.
import assert from 'node:assert/strict';
import test from 'node:test';
import v8 from 'node:v8';
import { fixture } from './worker-fixture.mjs';

const bytecode = () => v8.getHeapCodeStatistics().bytecode_and_metadata_size;

test('a first request compiles the routes it can reach, not the whole Worker', async () => {
  const f = await fixture();
  const first = async (path, options) => {
    const before = bytecode();
    const res = await f.request(path, options);
    return { status: res.status, bytes: bytecode() - before };
  };

  const early = await first('/api/boot');
  const later = await first('/api/me');
  const post = await first('/api/favorite', { method: 'POST', body: '{}' });
  assert.equal(early.status, 200);
  assert.equal(later.status, 200);
  assert.equal(post.status, 401);
  // One function: the first request compiles 99.7% of the three together.
  const all = early.bytes + later.bytes + post.bytes;
  assert.ok(early.bytes < all * 0.45, `the first request compiled ${early.bytes} of ${all} bytes`);
  await f.finish();
});
