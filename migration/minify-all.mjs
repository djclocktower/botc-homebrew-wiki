// Minifies every asset and checks each result, spread over the machine's cores:
// this is most of the build's CPU time, and Cloudflare builds on four.
import { availableParallelism } from 'node:os';
import { fileURLToPath } from 'node:url';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import vm from 'node:vm';
import { minifyCSS, minifyJS, significantJS } from './minify.mjs';

// Files named here ship unminified whatever the minifier thinks.
const NO_MINIFY = new Set([]);
// { body, why }: `why` is set when the file ships as written.
export function minifyOne(file, body) {
  if (NO_MINIFY.has(file)) return { body };
  let why;
  const skip = reason => { why = reason; };
  if (file.endsWith('.css')) {
    const out = minifyCSS(body, skip);
    if (out == null) return { body, why };
    // Determinism is what lets --check compare against the committed archive.
    if (minifyCSS(body) !== out) throw new Error('CSS minifier is not deterministic: ' + file);
    return { body: out, why };
  }
  // A file that is not a classic script (a module, say) is left alone.
  try { new vm.Script(body, { filename: file }); } catch { return { body, why: 'not a classic script' }; }
  const out = minifyJS(body, skip);
  if (out == null) return { body, why };
  if (minifyJS(body) !== out) throw new Error('JS minifier is not deterministic: ' + file);
  // A minifier bug fails the build, never the site: the minified copy must be
  // the same token stream and must still compile (what `node --check` does).
  if (significantJS(out).join('\0') !== significantJS(body).join('\0')) throw new Error('Minified tokens differ: ' + file);
  try { new vm.Script(out, { filename: 'immutable/' + file }); }
  catch (error) { throw new Error('Minified copy does not compile: ' + file + ': ' + error.message); }
  return { body: out, why };
}
const minifyBatch = batch => Object.fromEntries(Object.entries(batch).map(([file, body]) => [file, minifyOne(file, body)]));

// { file: source } in, { file: { body, why } } out. A failure in any file rejects.
export async function minifyAll(sources, threads = Math.min(4, availableParallelism())) {
  const files = Object.keys(sources).sort((a, b) => sources[b].length - sources[a].length);
  if (threads < 2 || files.length < 16) return minifyBatch(sources);
  // Biggest first, each to the lightest pile, so the piles finish together.
  const piles = Array.from({ length: threads }, () => ({ size: 0, batch: {} }));
  for (const file of files) {
    const pile = piles.reduce((a, b) => (b.size < a.size ? b : a));
    pile.batch[file] = sources[file]; pile.size += sources[file].length;
  }
  const run = batch => new Promise((resolve, reject) => {
    const worker = new Worker(fileURLToPath(import.meta.url), { workerData: { minifyBatch: batch } });
    worker.once('message', resolve); worker.once('error', reject);
    worker.once('exit', code => reject(new Error('Minify worker stopped early (' + code + ')')));
  });
  // One pile stays on this thread.
  const [own, ...others] = piles;
  const running = others.map(pile => run(pile.batch));
  return Object.assign({}, ...await Promise.all([...running, (async () => minifyBatch(own.batch))()]));
}
if (!isMainThread && workerData && workerData.minifyBatch) parentPort.postMessage(minifyBatch(workerData.minifyBatch));
