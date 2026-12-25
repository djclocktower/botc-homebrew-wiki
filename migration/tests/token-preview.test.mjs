/* The Token Tool's preview: only what changed is drawn again, the picture is
   the same as one drawn from nothing, and previews never queue up. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const root = new URL('../../', import.meta.url);
const read = f => readFile(new URL(f, root), 'utf8');
const py = spawnSync('python3', ['-c', 'import PIL, numpy']).status === 0;
const skip = py ? false : 'needs python3 with Pillow and numpy';

function python(code) {
  const out = spawnSync('python3', ['-c', `
import base64, io, json, os, sys, tempfile
sys.path.insert(0, '.')
from PIL import Image, ImageDraw
import web_render as wr, gen, deco, glyphs
tmp = tempfile.mkdtemp()
def icon(name, color, box=(60, 90, 330, 400)):
    im = Image.new('RGBA', (400, 420), (0, 0, 0, 0)); ImageDraw.Draw(im).ellipse(box, fill=color)
    p = os.path.join(tmp, name); im.save(p); return p
E = dict(name='Curarist', ability='Each night, choose a player: they die. [+1 Outsider]', team='minion', firstNight=3,
         otherNight=4, setup=True, reminders=['DEAD', 'NO ABILITY'], _art=icon('a.png', (200, 30, 30, 200)))
def preview(adj, **more):
    quick = more.pop('quick', True)
    r = json.loads(wr.web_preview(json.dumps(dict(E, _adj=adj, **more)), json.dumps(dict(preview_scale=0.4, quick=quick))))
    raw = wr.take_quick() if quick else base64.b64decode(r['png'])
    im = Image.open(io.BytesIO(raw)); im.load()
    return im.mode, im.size, im.tobytes(), r['long'], r['letters']
${code}`], { cwd: fileURLToPath(new URL('assets/tokens/', root)), env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' }, encoding: 'utf8' });
  assert.equal(out.status, 0, out.stderr);
  return JSON.parse(out.stdout);
}

test('moving the icon draws neither the name, the ability nor the background again', { skip }, () => {
  const n = python(`
n = dict(name=0, ability=0, frame=0, png=0)
def count(mod, fn, k):
    real = getattr(mod, fn)
    def f(*a, **kw): n[k] += 1; return real(*a, **kw)
    setattr(mod, fn, f)
count(gen, 'render_name', 'name'); count(gen, 'render_ability', 'ability'); count(deco, 'frame_for', 'frame')
real_save = Image.Image.save
def save(self, *a, **kw): n['png'] += 1; return real_save(self, *a, **kw)
Image.Image.save = save
for i in range(6): preview({'icon_dx': i, 'icon_scale': 1 + i / 100})
moved = dict(n)
preview({'icon_dx': 5, 'leaf_dy': 9})
print(json.dumps([moved, n, len(wr._kept)]))`);
  assert.deepEqual(n[0], { name: 1, ability: 1, frame: 1, png: 0 });
  assert.deepEqual(n[1], { name: 1, ability: 1, frame: 2, png: 0 }, 'a leaf is part of the background');
  assert.ok(n[2] <= 4, 'one of each layer is kept');
});

test('a preview is the picture that drawing everything afresh gives', { skip }, () => {
  const bad = python(`
bad = []
def check(what, adj, **more):
    preview({})                                  # what a slider starts from is what is kept
    got = preview(adj, **more)
    if got != preview(adj, quick=False, **more): bad.append(what)
    return got
first = check('nothing', {})
step = dict(name_gaps={'2': 0.3}, leaves='off', flower='off')
for k, v in wr.ADJ_DEFAULTS.items():
    if k.startswith('rem_'): continue            # reminder tokens only
    preview({})
    if preview({k: step.get(k, 7 if v == 0 else 1.2)}) == first: bad.append(k + ' did not show')
for what, more in (('name', dict(name='Someone Else')), ('ability', dict(ability='You are drunk.')), ('first night', dict(firstNight=0)),
                   ('other nights', dict(otherNight=0)), ('no setup', dict(setup=False)), ('reminders', dict(reminders=['A']))):
    if check(what, {}, **more) == first: bad.append(what + ' did not show')
for size in (0.6, 1.4, 0.6):                     # the flower dodges a long name
    long = dict(adj={'name_size': size}, name='Bad Omen Of The North')
    if preview(**long) != preview(**long, quick=False): bad.append('the flower did not follow the name')
art = icon('leaf.png', (30, 200, 30, 255))
for kind in ('token_bg', 'flower', 'leaves', 'fn_leaf', 'on_leaf'):
    preview({}); wr.set_asset(kind, art)
    if preview({}) == first: bad.append(kind + ' did not show')
    wr.clear_asset(kind)
    if preview({}) != first: bad.append(kind + ' stayed')
stat = os.stat(E['_art'])
icon('a.png', (30, 30, 200, 200), (90, 60, 330, 400)); os.utime(E['_art'], (stat.st_atime, stat.st_mtime))
if preview({}) == first: bad.append('the old icon stayed')
long = 'Each night, choose a player and learn if they are evil, drunk or poisoned. ' * 6
if [preview({'icon_dx': i}, ability=long)[3] for i in range(3)] != [True] * 3: bad.append('too long is said once')
if [preview({'icon_dx': i}, name='\\u592a\\u4e00')[4] for i in range(3)] != [True] * 3: bad.append('letters are said once')
letters = os.path.join(tmp, 'letters')
with open(letters, 'wb') as f: f.write(bytes([255]) * 16000)
wr.add_glyphs(json.dumps([dict(role='name', c=c, w=80, h=100, left=5, top=-100, adv=90) for c in '\\u592a\\u4e00']), letters)
if preview({}, name='\\u592a\\u4e00')[4]: bad.append('letters still missing')
print(json.dumps(bad))`);
  assert.deepEqual(bad, []);
});

/* quick is the preview; quick=False draws everything from nothing, as a saved
   token does. TOKEN_STEPS=3000 (and TOKEN_SEED) for a long run. */
test('any run of changes, art swaps and undos shows what a clean drawing shows', { skip }, () => {
  const [bad, seen] = python(`
import random
seed = int(os.environ.get('TOKEN_SEED') or 7); R = random.Random(seed); bad = []; seen = {}
colors = [(200, 30, 30, 255), (30, 200, 30, 160), (30, 30, 200, 255), (240, 240, 20, 90)]
pool = [icon('p%d.png' % i, c, (20 + 40 * i, 60, 200 + 60 * i, 260 + 50 * i)) for i, c in enumerate(colors)]
art = os.path.join(tmp, 'now.png')
def draw(i):
    with open(pool[i], 'rb') as f, open(art, 'wb') as g: g.write(f.read())
chars = [dict(name=n, ability=a, firstNight=f, otherNight=o, setup=s, reminders=['X'] * r) for n, a, f, o, s, r in (
    ('Imp', 'Each night*, choose a player: they die.', 0, 24, False, 1), ('Bad Omen Of The North', 'You are drunk. [+1 Outsider]', 3, 0, True, 0),
    ('H\u00f3-moryn', 'Each night, choose a player & learn if they are evil, drunk or poisoned. ' * 5, 0.5, 9998.2, True, 12),
    ('\u592a\u4e00', '\u592a [\u4e00]', None, None, None, 7))]
spare = {k: v for k, v in wr.ADJ_DEFAULTS.items() if not k.startswith('rem_')}
state = dict(c=0, adj={}, margin=1.05); past = []; custom = {}; draw(0)
def letters(n):
    p = os.path.join(tmp, 'g'); open(p, 'wb').write(bytes([n]) * 16000)
    wr.add_glyphs(json.dumps([dict(role=r, c='\u592a', w=80, h=100, left=5, top=-100, adv=90) for r in ('name', 'ability')]), p)
for step in range(int(os.environ.get('TOKEN_STEPS') or 60)):
    past.append(json.dumps(state)); op = R.choice(['adj'] * 8 + ['undo'] * 3 + ['char', 'reset', 'icon', 'art', 'art off', 'letters', 'margin', 'same'])
    if op == 'adj':
        k = R.choice(list(spare)); v = spare[k]
        state['adj'][k] = (R.choice(['auto', 'on', 'off']) if v == 'auto' else {str(R.randrange(4)): R.choice([-0.2, 0.3])} if k == 'name_gaps'
                           else R.randrange(-60, 60) if isinstance(v, int) else round(R.uniform(0, 0.3) if k == 'name_kern' else R.uniform(0.5, 1.5), 2))
        op = k
    elif op == 'undo': past.pop(); state = json.loads(past.pop(R.randrange(len(past)))) if past else state
    elif op == 'char': state['c'] = R.randrange(len(chars))
    elif op == 'reset': state['adj'] = {}
    elif op == 'icon': draw(R.randrange(4))
    elif op == 'art': wr.set_asset(R.choice(['token_bg', 'flower', 'leaves', 'fn_leaf', 'on_leaf']), R.choice(pool))
    elif op == 'art off': wr.clear_asset(R.choice(['token_bg', 'flower', 'leaves', 'fn_leaf', 'on_leaf']))
    elif op == 'letters': letters(R.choice([90, 255]))
    elif op == 'margin': state['margin'] = R.choice([1.0, 1.05, 1.15])
    e = json.dumps(dict(chars[state['c']], _art=art, _adj=state['adj'])); o = dict(char_margin=state['margin'], preview_scale=0.4)
    q = json.loads(wr.web_preview(e, json.dumps(dict(o, quick=True)))); f = json.loads(wr.web_preview(e, json.dumps(o)))
    a, b = Image.open(io.BytesIO(wr.take_quick())), Image.open(io.BytesIO(base64.b64decode(f.pop('png'))))
    if q != f or a.size != b.size or a.tobytes() != b.tobytes(): bad.append('seed %d step %d: %s' % (seed, step, op))
    if len(wr._kept) > 4: bad.append('more is kept than one of each')
    seen[op] = seen.get(op, 0) + 1
print(json.dumps([bad[:5], sum(seen.values())]))`);
  assert.deepEqual(bad, []);
  assert.ok(seen >= 60);
});

test('when a kept layer fails, the token is drawn from nothing', { skip }, () => {
  const bad = python(`
bad = []
clean = preview({'icon_dx': 9}, quick=False)
for broken in ('_trimmed', '_icon', '_frame_layer', '_keep'):
    preview({}); real = getattr(wr, broken)
    def boom(*a, **kw): raise MemoryError()
    setattr(wr, broken, boom); wr._kept.clear()
    if preview({'icon_dx': 9}) != clean: bad.append(broken)
    setattr(wr, broken, real)
    if wr._kept: bad.append(broken + ' left something kept')
    if preview({'icon_dx': 9}) != clean: bad.append('after ' + broken)
# a layer that looks at its settings some way that cannot be noted
real = deco.frame_for
deco.frame_for = lambda **kw: (list(kw['adj']), real(**kw))[1]
if preview({'icon_dx': 9}) != clean or preview({'icon_dx': 9}) != clean: bad.append('a loop over the settings')
deco.frame_for = real
# and one that starts to read something new needs no list kept up to date
wr_name = wr._name_layer
wr._name_layer = lambda e, a: (wr_name(e, a), e.get('team'), a['rem_icon_scale'])[0]
preview({}); at = wr._kept['name']; preview({}, team='demon')
if wr._kept['name'] is at: bad.append('a new input was not noticed')
print(json.dumps(bad))`);
  assert.deepEqual(bad, []);
});

test('sheets and saved tokens never use a kept layer', { skip }, () => {
  const n = python(`
wr._kept.clear()
e = dict(E, _count=2, _rem=[dict(text='DEAD', count=1)], _adj={})
preview({}, quick=False); wr.web_sheets(json.dumps([e]), json.dumps(dict(dpi=72)))
print(len(wr._kept))`);
  assert.equal(n, 0);
});

async function tool() {
  const src = await read('assets/token-tool.js');
  const a = src.indexOf('  function coalesced('), b = src.indexOf('  var liveMain', a);
  assert.ok(a >= 0 && b > a);
  let now = 0;
  const box = vm.createContext({ console, performance: { now: () => now } });
  vm.runInContext(src.slice(a, b), box);
  return { box, src, after: ms => { now += ms; } };
}
const turn = () => new Promise(r => setImmediate(r));

test('previews never queue: one is drawn, one waits, and it is the newest', async () => {
  const { box, after } = await tool();
  let value = 0, slug = 'imp';
  const drawn = [], done = [];
  const tick = box.coalesced(() => { drawn.push(slug + value); return new Promise(r => done.push(r)); }, () => slug);
  assert.equal(box.sliderWait(tick, 280), 280, 'the first waits');
  for (value = 1; value <= 40; value++) tick();
  value = 40;
  assert.deepEqual(drawn, ['imp1']);
  after(900); done[0](); await turn();
  assert.deepEqual(drawn, ['imp1', 'imp40']);
  assert.equal(box.sliderWait(tick, 280), 280, 'where drawing is slow a slider still waits');
  slug = 'baron'; tick();
  assert.deepEqual(drawn, ['imp1', 'imp40', 'baron40'], 'another character does not wait for this one');
  after(60); done[1](); done[2](); await turn();
  assert.equal(drawn.length, 3);
  assert.equal(box.sliderWait(tick, 280), 0, 'where it is quick a slider does not');
});

test('a drawing that fails does not stop the next', async () => {
  const { box } = await tool();
  let n = 0;
  box.console = { error() {} };
  const tick = box.coalesced(() => { n++; if (n === 1) throw new Error('no'); return n === 2 ? Promise.reject(new Error('no')) : null; }, () => 'imp');
  for (let i = 0; i < 3; i++) { tick(); await turn(); }
  assert.equal(n, 3);
});

test('only the two previews ask for the uncompressed picture', async () => {
  const { src } = await tool();
  const save = src.slice(src.indexOf('function saveEditorToken('), src.indexOf('function closeEditor('));
  assert.ok(save.length > 100 && !/quick/i.test(save), 'a saved token is a proper PNG');
  assert.equal(src.match(/quickOpts\(\)/g).length, 3);
  assert.ok(!/quick/i.test(await read('assets/token-auto.js')));
});
