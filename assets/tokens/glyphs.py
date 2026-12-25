"""
glyphs.py -- letters the token fonts do not have.

Each piece of token text is drawn in its own font. A letter that font lacks
(Cyrillic, Greek, Vietnamese...) is drawn in Open Sans, which is already here
for the reminders. One Open Sans lacks too (Chinese, Japanese, Korean, a
symbol) is drawn by the BROWSER with a font on the reader's device: the page's
worker asks missing(), draws each letter once and hands the pictures to add()
before anything is rendered. No font of that size is shipped.

Text every letter of which the first font has never comes through here, so it
renders exactly as it always did.
"""
import json, unicodedata
from PIL import Image, ImageChops, ImageDraw, ImageFont

REF = 160                    # the em size, in px, the browser draws at
FALLBACK = {'name': 'fonts/OpenSans-SemiBold.ttf',
            'ability': 'fonts/OpenSans-Regular.ttf',
            'reminder': 'fonts/OpenSans-SemiBold.ttf'}

_fonts, _has, _drawn, _scaled, _adv = {}, {}, {}, {}, {}
version = object()           # a new one whenever the browser's letters change
bad = set()                  # letters nothing could draw properly, since begin()

def begin():
    bad.clear()

def font(path, size):
    k = (path, size)
    if k not in _fonts:
        _fonts[k] = ImageFont.truetype(path, size)
    return _fonts[k]

def has(path, ch):
    """Does this font hold ch? A letter it lacks draws its 'missing' box."""
    k = (path, ch)
    if k not in _has:
        f = font(path, 64)
        box = '\U0010ffff'
        _has[k] = (f.getlength(ch) != f.getlength(box)
                   or bytes(f.getmask(ch)) != bytes(f.getmask(box)))
    return _has[k]

def clusters(text):
    """Letters, each with the combining marks that sit on it."""
    out = []
    for ch in text:
        if out and out[-1] != ' ' and (unicodedata.combining(ch) or ch in '\u200d\ufe0e\ufe0f'):
            out[-1] += ch
        else:
            out.append(ch)
    return out

def covered(text, path):
    return all(has(path, c) for c in text)

# Right-to-left or joined-up writing: one letter at a time, left to right,
# is not how it is written, so it is drawn but always reported.
def _shaped(ch):
    o = ord(ch[0])
    return 0x590 <= o < 0x900 or 0x900 <= o < 0xE00 or 0x1000 <= o < 0x10A0 or \
        0x1780 <= o < 0x18B0 or 0xFB1D <= o < 0xFE00 or 0xFE70 <= o < 0xFEFF

def source(c, path, role):
    """('font', path) or ('picture', (mask, left, top, advance)) or None."""
    if covered(c, path):
        return 'font', path
    if covered(c, FALLBACK[role]):
        if _shaped(c): bad.add(c)
        return 'font', FALLBACK[role]
    g = _drawn.get((role, c))
    if g is None or _shaped(c):
        bad.add(c)
    if g is not None:
        return 'picture', g
    return None

def advance(c, f, role):
    k = (f.path, f.size, role, c)
    if k not in _adv:
        s = source(c, f.path, role)
        if s is None:
            _adv[k] = f.getlength(c)
        elif s[0] == 'font':
            _adv[k] = (f if s[1] == f.path else font(s[1], f.size)).getlength(c)
        else:
            _adv[k] = s[1][3] * f.size / float(REF)
    return _adv[k]

def draw(d, x, y, c, f, role, fill, stroke=0, stroke_fill=None):
    """One cluster with its line's top at y, as ImageDraw.text(xy) places f."""
    s = source(c, f.path, role)
    if s is None or (s[0] == 'font' and s[1] == f.path):
        d.text((x, y), c, font=f, fill=fill, stroke_width=stroke, stroke_fill=stroke_fill)
        return
    base = y + f.getmetrics()[0]
    if s[0] == 'font':
        d.text((x, base), c, font=font(s[1], f.size), fill=fill, anchor='ls',
               stroke_width=stroke, stroke_fill=stroke_fill)
        return
    mask, left, top, _ = s[1]
    if mask is None:
        return
    k = f.size / float(REF)
    m = _scaled.get((role, c, f.size))
    if m is None:
        m = mask.resize((max(1, round(mask.width * k)), max(1, round(mask.height * k))), Image.LANCZOS)
        if len(_scaled) > 2000: _scaled.clear()
        _scaled[(role, c, f.size)] = m
    px, py = round(x + left * k), round(base + top * k)
    if stroke:
        # the outline: the letter stamped round a circle of the stroke's width
        o = Image.new('L', (m.width + 2 * stroke, m.height + 2 * stroke), 0)
        for dx in range(-stroke, stroke + 1):
            for dy in range(-stroke, stroke + 1):
                if dx * dx + dy * dy <= stroke * stroke + 1:
                    t = Image.new('L', o.size, 0)
                    t.paste(m, (stroke + dx, stroke + dy))
                    o = ImageChops.lighter(o, t)
        d.bitmap((px - stroke, py - stroke), o, fill=stroke_fill or fill)
    d.bitmap((px, py), m, fill=fill)

# ---- asking the browser ----
def missing(items_json):
    """[{role, text}] -> [{role, c}]: the letters only the browser can draw."""
    out, seen = [], set()
    for it in json.loads(items_json):
        role, text = it.get('role'), unicodedata.normalize('NFC', str(it.get('text') or ''))
        if role not in FALLBACK:
            continue
        for c in clusters(text.upper() if role == 'name' else text):
            if (role, c) in seen or (role, c) in _drawn or not c.strip():
                continue
            seen.add((role, c))
            if not (any(covered(c, p) for p in OWN[role]) or covered(c, FALLBACK[role])):
                out.append({'role': role, 'c': c})
    return json.dumps(out)

OWN = {'name': ('fonts/dumbledor2.ttf', 'fonts/trade-gothic-lt-std.otf'),
       'ability': ('fonts/trade-gothic-lt-std.otf',),
       'reminder': ('fonts/OpenSans-SemiBold.ttf',)}

def add(list_json, path):
    """The browser's pictures: [{role, c, w, h, left, top, adv}] and one file
    of their alpha bytes end to end."""
    global version
    _adv.clear(); _scaled.clear()
    with open(path, 'rb') as fh:
        raw = fh.read()
    at = 0
    for g in json.loads(list_json):
        version = object()
        n = g['w'] * g['h']
        mask = Image.frombytes('L', (g['w'], g['h']), raw[at:at + n]) if n else None
        at += n
        _drawn[(g['role'], g['c'])] = (mask, g['left'], g['top'], g['adv'])
