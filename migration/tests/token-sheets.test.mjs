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
def forget(): wr._tokens_kept.clear(); wr._blanks.clear(); wr._tokens_from = None; glyphs._adv.clear(); glyphs._scaled.clear()
def pages(r): return [f['b64'] for f in r['files']]
def fresh(cs, **o):
    forget(); return press(cs, **o)[1]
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
wr.web_preview(json.dumps(A[1]), json.dumps({'quick': True}))      # drawn between presses, changes nothing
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

test('any value in the toolkit changing, known about or not, draws everything again', { skip }, async () => {
  const r = await python(`
import gen, reminder
A = [token('One')]
press(A)
def after(change): change(); return [press(A)[0], press(A)[0]]
out = {
  'colour': after(lambda: setattr(gen, 'FILL', (200, 0, 0, 255))),
  'a pixel drawn onto the stock art': after(lambda: deco.BARE.putpixel((467, 464), (1, 2, 3, 255))),
  'a pixel of a leaf in a list': after(lambda: deco.REAL_TOP[3].putpixel((5, 5), (1, 2, 3, 255))),
  'a value nobody has thought of': after(lambda: setattr(reminder, 'BRAND_NEW', {'a': [1]})),
  'and inside it': after(lambda: reminder.BRAND_NEW['a'].append(2)),
  'a letter': after(lambda: glyphs._drawn.update({('name', 'x'): (None, 0, 0, 1)})),
  'another function': after(lambda: setattr(gen, 'autocrop', lambda im: im)),
}
print(json.dumps(out))`);
  for (const [what, n] of Object.entries(r)) assert.deepEqual(n, [2, 0], what);
});

test('when keeping goes wrong the token is drawn, and the sheet is right', { skip }, async () => {
  const r = await python(`
A = [token('One')]
right = press(A)[1]
def spoil(f):
    for k, v in list(wr._tokens_kept.items()): wr._tokens_kept[k] = f(v)
    n, got = press(A); return [n, got == right]
def broken(name):
    def no(*a, **k): raise MemoryError('no')
    real = getattr(wr, name); setattr(wr, name, no)
    try: n, got = press(A)
    finally: setattr(wr, name, real)
    return [n, got == right]
out = [spoil(lambda v: (v[0][:50],) + v[1:]), spoil(lambda v: (v[0][:-9] + b'123456789',) + v[1:]),
       spoil(lambda v: (v[0], (3, 3)) + v[2:]), broken('_blank'), broken('_toolkit_state')]
print(json.dumps(out))`);
  assert.deepEqual(r, [[2, true], [2, true], [2, true], [2, true], [2, true]]);
});

// STEPS and SEED run it longer: STEPS=2000 node --test this file.
test('a long random run of changes: every page is the one a clean start makes', { skip }, async () => {
  const r = await python(`
import random
R = random.Random(${Number(process.env.SEED) || 7})
STEPS = ${Number(process.env.STEPS) || 12}
KINDS = ('token_bg', 'rem_bg', 'flower', 'leaves', 'fn_leaf', 'on_leaf')
def paint(name):
    im = Image.new('RGBA', (120, R.choice((90, 120, 150))), (0, 0, 0, 0))
    x, y = R.randrange(50), R.randrange(50)
    ImageDraw.Draw(im).ellipse((x, y, x + 60, y + 35), fill=tuple(R.randrange(256) for _ in range(3)) + (255,))
    im.save(DIR + '/' + name); return DIR + '/' + name
ART = [paint('r%d.png' % i) for i in range(4)]
WORDS = ['Imp', 'Grim Peeker', 'Médium', '\\u592a\\u4e00', 'O', 'The Long Name Of It']
TEXT = ['You are safe.', 'Each night*, choose a player: they die. [+1 Outsider]', 'word ' * 90, '\\u6bcf\\u591c']
REMS = ['Dead', 'No Ability', 'Is The Drunk', '\\u6b7b']
def one(): return token(R.choice(WORDS), _art=R.choice(ART))
cast, o = [one() for _ in range(3)], {}
ADJ = dict(icon_scale=(.7, 1, 1.3), icon_dx=(0, 20), all_scale=(.8, 1, 1.2), name_size=(1, 1.2), abil_size=(1, .8), abil_dy=(0, 9),
    bg_scale=(1, .9), bg_rot=(0, 30), leaves=('auto', 'off'), leaf_dx=(0, 15), flower=('auto', 'on', 'off'), fn_rot=(0, 45),
    on_scale=(1, 1.4), rem_icon_scale=(1, .8), rem_text_size=(1, .8), name_gaps=(None, {'0': .2}), name_kern=(0, .1))
def edit(c):
    k = R.choice(['name', 'ability', 'firstNight', 'otherNight', 'setup', 'reminders', '_art', '_adj', '_adj', '_adj', '_count', '_rem', '_premade', '_premade'])
    if k == 'name': c[k] = R.choice(WORDS)
    elif k == 'ability': c[k] = R.choice(TEXT)
    elif k in ('firstNight', 'otherNight'): c[k] = R.choice((0, 12.5))
    elif k == 'setup': c[k] = not c[k]
    elif k == 'reminders': c[k] = ['a'] * R.randrange(9)
    elif k == '_art': c[k] = R.choice(ART + [DIR + '/none.png'])
    elif k == '_count': c[k] = R.randrange(4)
    elif k == '_rem': c[k] = [{'text': t, 'count': R.randrange(3)} for t in R.sample(REMS, R.randrange(3))]
    elif k == '_premade': c[k] = R.choice([None] + ART)
    elif k == '_adj':
        a = R.choice(list(ADJ)); c['_adj'] = dict(c['_adj'], **{a: R.choice(ADJ[a])})
    return k
def step():
    what = R.choice(['edit'] * 8 + ['paper'] * 5 + ['file'] * 2 + ['custom', 'cast', 'back', 'letter', 'preview', 'limit'])
    if what == 'edit': what += ' ' + edit(R.choice(cast))
    elif what == 'paper':
        k, v = R.choice([('paper', 'A4'), ('paper', 'Letter'), ('paper', 'Custom'), ('paper_w_mm', 120), ('paper_h_mm', 90), ('layout', 'grid'),
            ('layout', 'alternating'), ('pad_mm', 0), ('pad_mm', 3), ('format', 'pdf'), ('format', 'png'), ('dpi', 72), ('dpi', 60),
            ('char_margin', 1.0), ('char_margin', 1.05), ('rem_margin', 1.25), ('rem_margin', 1.1), ('want_rem', False), ('want_rem', True)])
        o[k] = v; what = '%s %s' % (k, v)
    elif what == 'file': paint(R.choice(ART).split('/')[-1])
    elif what == 'custom':
        k = R.choice(KINDS)
        if R.random() < .5: wr.clear_asset(k)
        else: wr.set_asset(k, R.choice(ART))
        what += ' ' + k
    elif what == 'cast':
        if len(cast) > 1: cast.pop(R.randrange(len(cast)))
        cast.insert(R.randrange(len(cast) + 1), one())
    elif what == 'back': cast.append(json.loads(json.dumps(R.choice(past)))) if past else None; del cast[4:]
    elif what == 'letter':
        w = R.randrange(9, 30); open(DIR + '/g.bin', 'wb').write(bytes([200] * w * 20))
        wr.add_glyphs(json.dumps([{'role': 'name', 'c': '\\u592a', 'w': w, 'h': 20, 'left': 0, 'top': -20, 'adv': w}]), DIR + '/g.bin')
    elif what == 'preview': wr.web_preview(json.dumps(R.choice(cast)), json.dumps({'kind': R.choice(('char', 'reminder'))}))
    else: wr.KEEP_MAX = R.choice((0, 60000))         # for one press
    return what
def undated(r):
    # a PDF carries the second it was made
    import re
    return [re.sub(rb'D:[0-9]+Z', b'', base64.b64decode(f['b64'])) for f in r['files']], r['thumbs'], r['notes'], r['counts']
past, log, saved, wrong = [], [], 0, None
for i in range(STEPS):
    wr.KEEP_MAX = 1 << 26
    log.append(' + '.join(step() for _ in range(R.choice((1, 1, 2)))))
    past.append(json.loads(json.dumps(R.choice(cast)))); del past[:-6]
    n, got = press(cast, **o)
    size = sum(len(v[0]) for v in wr._tokens_kept.values())
    keep = dict(wr._tokens_kept), dict(wr._blanks), wr._tokens_from
    forget(); m, clean = press(cast, **o)
    saved += m - n
    if undated(got) != undated(clean) or size > wr.KEEP_MAX:
        wrong = [i, log[-6:]]; break
    # carry on from the kept tokens, not the clean ones
    wr._tokens_kept.clear(); wr._tokens_kept.update(keep[0]); wr._blanks.clear(); wr._blanks.update(keep[1]); wr._tokens_from = keep[2]
print(json.dumps({'wrong': wrong, 'steps': len(log), 'saved': saved}))`);
  assert.equal(r.wrong, null, 'a page differed: ' + JSON.stringify(r.wrong));
  assert.ok(r.saved > 5, 'and the kept tokens were used: ' + r.saved);
});
