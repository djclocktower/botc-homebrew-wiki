/* The Token Tool's Python, already compiled. Python, numpy and Pillow come as
   source, and the browser's Python keeps nothing between visits, so it used to
   compile them again every time the Token Tool was opened.

     node migration/make-token-engine.mjs           make assets/pyodide/compiled-<hash>/
     node migration/make-token-engine.mjs --check   fail if the committed copy differs

   Reads the untouched archives in assets/pyodide/ and writes the same three
   files with every .py turned into a .pyc by that very Python, so the version
   always matches. Nothing is left out. To stay the same size to download, the
   compiled copy has no docstrings (numpy keeps its own, it reads them) and no
   line numbers: an error inside a library names the function, not the line.
   The .pyc files are the "unchecked hash" kind, never compared with a source.

   The folder is cached for a year, so its name carries a hash of what is in
   it, and assets/token-worker.js is pointed at the new name. The untouched
   archives stay: the worker falls back to them. No dependencies. */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const dir = root + 'assets/pyodide/', workerFile = root + 'assets/token-worker.js';
const POINTER = /var COMPILED = '([^']*)';/;
const sha = b => createHash('sha256').update(b).digest('hex');

const PY = `
import _imp, ast, importlib._bootstrap_external as be, io, types, zipfile

def drop_docs(tree):
    for n in ast.walk(tree):
        if not isinstance(n, (ast.Module, ast.ClassDef, ast.FunctionDef, ast.AsyncFunctionDef)): continue
        b = n.body
        while b and isinstance(b[0], ast.Expr) and isinstance(b[0].value, ast.Constant) and isinstance(b[0].value.value, str): b.pop(0)
        if not b and not isinstance(n, ast.Module): b.append(ast.copy_location(ast.Pass(), n))
    return tree

def drop_lines(c):
    # "no location" (Objects/locations.md, code 15) for every instruction, eight to an entry
    n = len(c.co_code) // 2
    return c.replace(co_linetable=b'\\xff' * (n // 8) + (bytes([0xf8 | (n % 8 - 1)]) if n % 8 else b''),
        co_consts=tuple(drop_lines(x) if isinstance(x, types.CodeType) else x for x in c.co_consts))

def pyc(src, path, docs):
    c = compile(src if docs else drop_docs(ast.parse(src)), path, 'exec', dont_inherit=True, optimize=0)
    return bytes(be._code_to_hash_pyc(drop_lines(c), _imp.source_hash(be._RAW_MAGIC_NUMBER, src), False))

def rebuild(data, home, docs):
    out = io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(data)) as z, zipfile.ZipFile(out, 'w') as w:
        for i in z.infolist():
            if i.is_dir(): continue
            d, name = z.read(i), i.filename
            if name.endswith('.py'): d, name = pyc(d, home + name, docs), name + 'c'
            e = zipfile.ZipInfo(name, (1980, 1, 1, 0, 0, 0))
            e.compress_type, e.external_attr = zipfile.ZIP_DEFLATED, i.external_attr
            w.writestr(e, d, compresslevel=9)
    return out.getvalue()
`;

async function build() {
  const { loadPyodide } = createRequire(import.meta.url)(dir + 'pyodide.js');
  // No hash seed: a set in the code would be written in a different order each run.
  const py = await loadPyodide({ indexURL: dir, env: { PYTHONHASHSEED: '0' } });
  py.runPython(PY);
  const rebuild = py.globals.get('rebuild');
  const make = (file, home, docs) => {
    const out = rebuild(py.toPy(new Uint8Array(readFileSync(dir + file))).tobytes(), home, docs);
    return Buffer.from(out.toJs());
  };
  const lock = JSON.parse(readFileSync(dir + 'pyodide-lock.json'));
  const files = { 'python_stdlib.zip': make('python_stdlib.zip', '/lib/python312.zip/', false) };
  for (const name of ['numpy', 'pillow']) {
    const p = lock.packages[name];
    files[p.file_name] = make(p.file_name, '/lib/python3.12/site-packages/', name === 'numpy');
    p.sha256 = sha(files[p.file_name]);
  }
  const folder = 'compiled-' + sha(Object.values(files).map(sha).join()).slice(0, 12) + '/';
  for (const name of ['numpy', 'pillow']) lock.packages[name].file_name = folder + lock.packages[name].file_name;
  files['pyodide-lock.json'] = Buffer.from(JSON.stringify(lock));
  return { folder, files };
}

const { folder, files } = await build();
const worker = readFileSync(workerFile, 'utf8');
if (process.argv.includes('--check')) {
  const bad = [];
  if ((worker.match(POINTER) || [])[1] !== folder) bad.push('assets/token-worker.js does not point at ' + folder);
  for (const [name, body] of Object.entries(files)) {
    let have = null;
    try { have = readFileSync(dir + folder + name); } catch {}
    if (!have || !have.equals(body)) bad.push(folder + name + ' differs');
  }
  if (bad.length) { console.error(bad.join('\n') + '\nRun node migration/make-token-engine.mjs and commit the result.'); process.exit(1); }
  console.log('The compiled engine matches: ' + folder);
} else {
  if (!POINTER.test(worker)) throw new Error('No COMPILED line in assets/token-worker.js');
  for (const old of readdirSync(dir)) if (/^compiled-/.test(old)) rmSync(dir + old, { recursive: true });
  mkdirSync(dir + folder);
  for (const [name, body] of Object.entries(files)) {
    writeFileSync(dir + folder + name, body);
    console.log(folder + name, body.length);
  }
  writeFileSync(workerFile, worker.replace(POINTER, "var COMPILED = '" + folder + "';"));
}
