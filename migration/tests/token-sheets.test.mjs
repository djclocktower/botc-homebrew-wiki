// The Token Tool's printed sheets (assets/tokens/web_render.py): how a page is
// saved, and the finished tokens kept from one press of Generate to the next.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const tokens = fileURLToPath(new URL('../../assets/tokens/', import.meta.url));
const skip = spawnSync('python3', ['-c', 'import PIL, numpy']).status === 0 ? false : 'needs python3 with Pillow and numpy';

async function python(code) {
  const dir = await mkdtemp(join(tmpdir(), 'token-sheets-'));
  try {
    const out = spawnSync('python3', ['-c', `
import base64, hashlib, io, json, sys
sys.path.insert(0, '.')
import web_render as wr, deco, glyphs
from PIL import Image, ImageDraw
DIR = ${JSON.stringify(dir)}
def art(name, colour):
    im = Image.new('RGBA', (120, 120), (0, 0, 0, 0))
    ImageDraw.Draw(im).ellipse((20, 20, 100, 100), fill=colour)
    im.save(DIR + '/' + name); return DIR + '/' + name
drawn = []
def spy(name):
    real = getattr(wr, name)
    def f(*a, **k): drawn.append(name); return real(*a, **k)
    setattr(wr, name, f)
for n in ('render_character_token', 'render_reminder_token', '_premade_token'): spy(n)
def token(name, **k):
    return dict({'name': name, 'ability': 'Each night, choose a player.', 'firstNight': 1, 'otherNight': 0,
        'setup': False, 'reminders': ['Dead'], '_art': RED, '_adj': {}, '_count': 1,
        '_rem': [{'text': 'Dead', 'count': 1}]}, **k)
RED = art('red.png', (200, 0, 0, 255)); BLUE = art('blue.png', (0, 0, 200, 255))
def press(cs, **o):
    """What was drawn, and everything that came back."""
    drawn.clear()
    r = json.loads(wr.web_sheets(json.dumps(cs), json.dumps(dict({'dpi': 100, 'format': 'png'}, **o))))
    return len(drawn), r
def pages(r): return [f['b64'] for f in r['files']]
def fresh(cs, **o):
    wr._tokens_kept.clear(); return press(cs, **o)[1]
${code}
`], { cwd: tokens, env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' }, encoding: 'utf8' });
    assert.equal(out.status, 0, out.stderr);
    return JSON.parse(out.stdout);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('a page is saved without an alpha channel, at its true size, unless it is see-through', { skip }, async () => {
  const r = await python(`
def look(page):
    im = Image.open(io.BytesIO(wr.sheets_to_png([page], 400)[0]))
    return [im.mode, round(im.info['dpi'][0]), im.convert('RGBA').tobytes() == page.convert('RGBA').tobytes()]
white = Image.new('RGBA', (60, 80), (255, 255, 255, 255))
white.alpha_composite(Image.new('RGBA', (20, 20), (90, 10, 10, 120)), (5, 5))
clear = Image.new('RGBA', (60, 80), (255, 255, 255, 0))
print(json.dumps([look(white), look(clear)]))`);
  assert.deepEqual(r, [['RGB', 400, true], ['RGBA', 400, true]]);
});

test('paper, layout and copy counts draw nothing again, and the sheets are the same', { skip }, async () => {
  const r = await python(`
A = [token('One'), token('Two', _art=BLUE)]
more = [token('One', _count=3), A[1]]
out = [press(A)[0]]
for cs, o in ((A, {}), (A, {'paper': 'Letter', 'layout': 'alternating'}), (more, {})):
    n, got = press(cs, **o)
    out.append([n, got == fresh(cs, **o)])
print(json.dumps(out))`);
  assert.deepEqual(r, [4, [0, true], [0, true], [0, true]]);
});

test('anything a token is drawn from draws it again', { skip }, async () => {
  const r = await python(`
base = [token('One')]
out = {}
def check(name, cs, **o):
    press(base)
    n, got = press(cs, **o)
    out[name] = [n, pages(got) == pages(fresh(cs, **o))]
for name, k in {'name': {'name': 'Two'}, 'ability': {'ability': 'You are safe.'}, 'night': {'firstNight': 0},
        'other night': {'otherNight': 2}, 'setup': {'setup': True}, 'leaf count': {'reminders': ['a', 'b', 'c']},
        'adjustment': {'_adj': {'icon_scale': 1.3}}, 'letter spacing': {'_adj': {'name_gaps': {'0': .3}}},
        'art': {'_art': BLUE}, 'reminder': {'_rem': [{'text': 'Drunk', 'count': 1}]}}.items():
    check(name, [token('One', **k) if 'name' not in k else token(**k)])
check('margin', base, char_margin=1.2)
check('dpi', base, dpi=120)
# the same file name with another picture in it
press(base); before = press(base)[1]
art('red.png', (0, 160, 0, 255)); n, got = press(base)
out['art file'] = [n, pages(got) != pages(before)]
# custom art, on and off
for kind in ('token_bg', 'rem_bg', 'flower', 'leaves', 'fn_leaf', 'on_leaf'):
    cs = [token('One', setup=True, otherNight=2, **({} if kind == 'rem_bg' else {'_rem': []}))]
    plain = press(cs)[1]
    wr.set_asset(kind, BLUE); n, got = press(cs)
    wr.clear_asset(kind); m, back = press(cs)
    out[kind] = [n, m, pages(got) != pages(plain), pages(back) == pages(plain)]
# a saved token, then another in the same file
cs = [token('One', _premade=RED, _rem=[])]
one = press(cs)[1]; art('red.png', (9, 9, 9, 255)); n, two = press(cs)
out['saved token'] = [n, pages(one) != pages(two)]
# a letter the browser hands over later, and the note about it
cs = [token('\\u592a', _rem=[])]
first = press(cs)[1]; same = press(cs)[1]
open(DIR + '/g.bin', 'wb').write(bytes([255] * 400))
wr.add_glyphs(json.dumps([{'role': 'name', 'c': '\\u592a', 'w': 20, 'h': 20, 'left': 0, 'top': -20, 'adv': 22}]), DIR + '/g.bin')
n, got = press(cs)
out['letters'] = [first['notes'], same['notes'], n, got['notes']]
print(json.dumps(out))`);
  for (const key of ['name', 'ability', 'night', 'other night', 'setup', 'leaf count', 'letter spacing']) {
    assert.ok(r[key][0] >= 1, key + ' draws'); assert.equal(r[key][1], true, key);
  }
  for (const key of ['adjustment', 'art', 'dpi']) assert.deepEqual(r[key], [2, true], key);
  assert.deepEqual(r.margin, [1, true]);
  assert.deepEqual(r.reminder, [1, true]);
  assert.deepEqual(r['art file'], [2, true]);
  for (const kind of ['token_bg', 'rem_bg', 'flower', 'leaves', 'fn_leaf', 'on_leaf']) {
    const n = kind === 'rem_bg' ? 2 : 1;
    assert.deepEqual(r[kind], [n, n, true, true], kind);
  }
  assert.deepEqual(r['saved token'], [1, true]);
  assert.deepEqual(r.letters, [{ letters: ['\u592a'] }, { letters: ['\u592a'] }, 1, {}]);
});

test('what is kept has a limit, and is only what the last sheets used', { skip }, async () => {
  const r = await python(`
A = [token('One'), token('Two'), token('Three')]
size = lambda: sum(len(v[0]) for v in wr._tokens_kept.values())
full = press(A)[1]; all3 = size(); kept = len(wr._tokens_kept)
press(A[:1]); one = len(wr._tokens_kept)
wr._tokens_kept.clear(); wr.KEEP_MAX = all3 // 2
press(A); under = size() <= wr.KEEP_MAX; n, again = press(A)
print(json.dumps([kept, one, under, 0 < n < 4, again == full]))`);
  assert.deepEqual(r, [4, 2, true, true, true]);
});
