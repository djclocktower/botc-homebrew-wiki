// The ratchet. Counts every lint and type finding and compares the totals with
// baseline.json: a count may fall, never rise.
//   npm --prefix migration/lint install      once per checkout
//   node migration/lint/check.mjs            check
//   node migration/lint/check.mjs --update   after lowering a count, keep the gain
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
const root = fileURLToPath(new URL('../../', import.meta.url));
const bin = name => here + 'node_modules/.bin/' + name;
function run(file, args) {
  // Both tools exit non-zero when they find anything; the findings are on stdout.
  try { return execFileSync(file, args, { cwd: root, maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'inherit'] }).toString(); }
  catch (error) { if (error.stdout) return error.stdout.toString(); throw error; }
}

const counts = {};
const add = key => { counts[key] = (counts[key] || 0) + 1; };
const lint = JSON.parse(run(bin('eslint'), ['-c', here + 'eslint.config.mjs', '-f', 'json', 'worker', 'assets', '.']));
for (const file of lint) for (const message of file.messages) add(message.ruleId || 'syntax');
for (const line of run(bin('tsc'), ['-p', here + 'tsconfig.json', '--pretty', 'false']).split('\n')) {
  if (/error TS\d+/.test(line)) add('types');
}

const baselinePath = here + 'baseline.json';
const sorted = Object.fromEntries(Object.keys(counts).sort().map(key => [key, counts[key]]));
if (process.argv.includes('--update')) {
  writeFileSync(baselinePath, JSON.stringify(sorted, null, 2) + '\n');
  console.log('Baseline written.');
  process.exit(0);
}
const baseline = JSON.parse(readFileSync(baselinePath, 'utf8'));
let worse = 0;
for (const key of new Set([...Object.keys(baseline), ...Object.keys(counts)])) {
  const was = baseline[key] || 0, now = counts[key] || 0;
  if (now > was) worse++;
  if (now !== was) console.log((now > was ? 'WORSE  ' : 'better ') + key + ': ' + was + ' -> ' + now);
}
if (worse) { console.error('Lint or type findings went up. Fix them; the baseline only moves down.'); process.exit(1); }
console.log('Lint and types: no count went up.');
