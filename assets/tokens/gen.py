import json, math, unicodedata
import numpy as _np
from PIL import Image, ImageDraw, ImageFont, ImageFilter
import glyphs

FRAME = Image.open('frame_bare.png').convert('RGBA')
W, H = FRAME.size

# ---- true token disk geometry (measured from frame alpha) ----
DCX, DCY, R = 467, 464, 437

DUM = 'fonts/dumbledor2.ttf'
TG  = 'fonts/trade-gothic-lt-std.otf'
FILL = (12, 13, 7, 255)

# ability band
ABIL_TOP, ABIL_BOT = 142, 336
ABIL_PAD = 40                        # horizontal padding from the rim
ABIL_SIZE = 47                       # bumped to match almanac reference
# art
ART_CX, ART_CY = DCX, 545
ART_AREA = 150000     # target visual area (px^2)
ART_W_MAX, ART_H_MAX = 472, 410   # caps so wide/tall art can't overflow or crowd
# name arc (derived to match CLOAK placement): baseline circle r=668, centre above
NAME_ARC_CX = DCX
NAME_R_MAX, NAME_R_MIN = 582, 432     # short names flat, long names curve more
NAME_ADV_LO, NAME_ADV_HI = 320, 540  # advance range over which R interpolates
NAME_BOTTOM_Y = 840                  # fixed bottom-centre of the name
NAME_SIZE_MAX = 97
NAME_SPAN_MAX = math.radians(98)     # allow more sweep for long names
NAME_TRACK = 0.03                    # near-original tracking

def autocrop(im):
    bb = im.split()[-1].getbbox()
    return im.crop(bb) if bb else im

def chord_halfwidth(y):
    dy = abs(DCY - y)
    return math.sqrt(max(0.0, R*R - dy*dy))

# ---------- ABILITY (centered, inside circle, wrap to chord) ----------
def wrap(draw, text, font, maxw):
    out, cur = [], ''
    for w in text.split():
        t = (cur + ' ' + w).strip()
        if draw.textlength(t, font=font) <= maxw or not cur:
            cur = t
        else:
            out.append(cur); cur = w
    if cur: out.append(cur)
    return out

# Chinese and Japanese put no spaces between words, so a line may break after
# any letter, except in front of closing punctuation or after an opening mark.
_NO_START = set('\u3001\u3002\uff0c\uff0e\uff1a\uff1b\uff1f\uff01\uff09\u300d\u300f\u3011\u300b\u3009\u2019\u201d\u2026,.;:!?)]')
_NO_END = set('\uff08\u300c\u300e\u3010\u300a\u3008\u2018\u201c([')
ABIL_FLOOR = 28                      # the smallest size an ability is set at

def _breaks_anywhere(ch):
    o = ord(ch[0])
    return 0x2E80 <= o < 0xA000 or 0xF900 <= o < 0xFB00 or 0xFF00 <= o < 0xFF66 or 0x20000 <= o < 0x32000

def _units(text):
    """[(what joins it to the unit before, the unit)]: words, or single letters
    of a script written without spaces."""
    out = []
    for w in text.split():
        sep, cur, wide = ' ', '', False
        for c in glyphs.clusters(w):
            b = _breaks_anywhere(c)
            if cur and (b or wide) and c not in _NO_START and cur[-1] not in _NO_END:
                out.append((sep, cur)); sep, cur = '', ''
            cur += c; wide = b
        out.append((sep, cur))
    return out

def _abil_lines(units, f, top, width, cut):
    # circle-aware wrap: each line limited by the chord at its own height, minus padding
    lh = int(f.size * 1.12)
    todo, lines, y = list(units), [], top
    while todo:
        half = chord_halfwidth(y)
        avail = half*2 - 2*ABIL_PAD
        line = todo.pop(0)[1]
        if width(line) > half*2 - 10:         # wider than the token itself
            if not cut:
                return None, lh
            cs, n = glyphs.clusters(line), 1
            while n < len(cs) and width(''.join(cs[:n + 1])) <= avail:
                n += 1
            if n < len(cs):
                todo.insert(0, ('', ''.join(cs[n:])))
                line = ''.join(cs[:n])
        while todo and width(line + todo[0][0] + todo[0][1]) <= avail:
            line += todo[0][0] + todo[0][1]; todo.pop(0)
        lines.append(line); y += lh
    return lines, lh

fits = True                          # did the last ability drawn fit above the icon

def render_ability(text, size_mul=1.0, dy=0):
    global fits
    img = Image.new('RGBA', (W, H), (0,0,0,0))
    d = ImageDraw.Draw(img)
    text = unicodedata.normalize('NFC', text)
    units = _units(text)
    # Text the font covers is measured and drawn a line at a time, as ever.
    plain = glyphs.covered(''.join(text.split()), TG)
    top, bot = ABIL_TOP + int(dy), ABIL_BOT + int(dy)
    start = max(12, int(round(ABIL_SIZE * size_mul)))
    low = min(start - 1, max(8, int(round(37 * size_mul)))) + 1    # the usual smallest
    floor = min(low, max(8, int(round(ABIL_FLOOR * size_mul))))
    def layout(size, cut):
        f = _tg(size)
        def width(s):
            return d.textlength(s, font=f) if plain else sum(glyphs.advance(c, f, 'ability') for c in glyphs.clusters(s))
        lines, lh = _abil_lines(units, f, top, width, cut)
        return f, width, lines, lh
    # A word is only cut in two when no size gets it onto the token whole.
    for cut in (False, True):
        for size in range(start, floor - 1, -1):
            f, width, lines, lh = layout(size, cut)
            fits = lines is not None and len(lines)*lh <= (bot - top)
            if size == low and lines and not fits:
                # Just past the band but still above the icon: leave it at the
                # usual size rather than shrink it for a descender.
                last = f.getbbox(lines[-1])[3] if plain else lh
                fits = top + (len(lines) - 1)*lh + last <= bot + 14
            if fits:
                break
        if lines is not None:
            break
    total = len(lines)*lh
    # centre the block in the band so it sits lower (moved down) yet clears the art
    y = top + max(0, (bot - top - total)//2)
    # Setup text — anything in [square brackets], as "[+1 Outsider]" — is bold
    # on the official tokens. There is no Trade Gothic Bold in the toolkit, so
    # it is a stroke of the text colour round the same glyphs: the advance is
    # unchanged, so the wrapping above still measures it correctly.
    sw = max(1, int(round(f.size * 0.03)))
    bold = False                     # carries across lines: a bracket can wrap
    for ln in lines:
        x0 = DCX - width(ln)/2
        runs = []                    # [start, end, bold]
        for k, ch in enumerate(ln):
            if ch == '[': bold = True
            if runs and runs[-1][2] == bold: runs[-1][1] = k + 1
            else: runs.append([k, k + 1, bold])
            if ch == ']': bold = False
        for st, en, b in runs:
            x = x0 + width(ln[:st])
            if plain:
                if b: d.text((x, y), ln[st:en], font=f, fill=FILL, stroke_width=sw, stroke_fill=FILL)
                else: d.text((x, y), ln[st:en], font=f, fill=FILL)
                continue
            for c in glyphs.clusters(ln[st:en]):
                glyphs.draw(d, x, y, c, f, 'ability', FILL, sw if b else 0, FILL)
                x += glyphs.advance(c, f, 'ability')
        y += lh
    return img

# ---------- NAME (arced, per-glyph, embossed) ----------
# Dumbledor has 75 glyphs and no accented letters, so an accented name letter
# is drawn as its plain Dumbledor letter with Trade Gothic's accent above (or
# below) it; a letter with no plain form (Ø, Æ, Ł…) is drawn in Trade Gothic.
DUM_CHARS = set(' !"$&\'*,-./0123456789?@ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz')
MARKS = {0x300: '`', 0x301: '\u00b4', 0x302: '\u02c6', 0x303: '\u02dc', 0x304: '\u00af',
         0x306: '\u02d8', 0x307: '\u02d9', 0x308: '\u00a8', 0x30A: '\u02da', 0x30B: '\u02dd',
         0x30C: '\u02c7', 0x327: '\u00b8', 0x328: '\u02db'}
MARKS_BELOW = (0x327, 0x328)
_tg_cache = {}

def _tg(size):
    if size not in _tg_cache:
        _tg_cache[size] = ImageFont.truetype(TG, size)
    return _tg_cache[size]

def _ink(font, ch):
    """Ink box of ch drawn at (0, 0); getbbox() is wrong for Trade Gothic's accents."""
    o = font.size
    im = Image.new('L', (o * 3, o * 3))
    ImageDraw.Draw(im).text((o, o), ch, font=font, fill=255)
    b = im.getbbox() or (o, o, o, o)
    return (b[0] - o, b[1] - o, b[2] - o, b[3] - o)

def glyph_parts(ch, f):
    """(font, base letter, [combining marks]) for one name letter."""
    if ch in DUM_CHARS:
        return f, ch, []
    d = unicodedata.normalize('NFD', ch)
    if d[0] in DUM_CHARS and all(ord(m) in MARKS for m in d[1:]):
        return f, d[0], [ord(m) for m in d[1:]]
    return _tg(f.size), ch, []          # what Trade Gothic lacks: glyphs.py

def glyph_adv(ch, f):
    gf, base, _ = glyph_parts(ch, f)
    return gf.getlength(base) if gf is f else glyphs.advance(base, gf, 'name')

def _draw_glyph(d, xy, ch, f, fill):
    gf, base, marks = glyph_parts(ch, f)
    x, y = xy
    if gf is f:
        d.text((x, y), base, font=gf, fill=fill)
    else:
        glyphs.draw(d, x, y, base, gf, 'name', fill)
    if not marks:
        return
    bb = _ink(gf, base)                # ink box of the plain letter
    cx = x + (bb[0] + bb[2]) / 2.0
    tg = _tg(f.size)
    top, bot = y + bb[1], y + bb[3]
    for m in marks:
        mb = _ink(tg, MARKS[m])
        mx = cx - (mb[0] + mb[2]) / 2.0
        if m in MARKS_BELOW:
            my = bot - mb[1] - f.size * 0.02
        else:
            my = top - f.size * 0.05 - mb[3]
            top = my + mb[1]           # a second mark stacks above the first
        d.text((mx, my), MARKS[m], font=tg, fill=fill)

def glyph_tile(ch, f, asc, desc, pad=12):
    adv = glyph_adv(ch, f)
    top = int(f.size * 0.3) if glyph_parts(ch, f)[2] else 0   # room for an accent
    tw = max(1, int(math.ceil(adv)) + 2*pad)
    th = asc + desc + 2*pad + top
    x, yb = pad, pad + top
    # soft drop shadow for gentle lift off the parchment
    sh = Image.new('RGBA', (tw, th), (0,0,0,0))
    _draw_glyph(ImageDraw.Draw(sh), (x+1, yb+2), ch, f, (0,0,0,150))
    sh = sh.filter(ImageFilter.GaussianBlur(1.6))
    tile = sh
    g = ImageDraw.Draw(tile)
    # whisper of a top-left highlight (peeks out from under the fill)
    _draw_glyph(g, (x-1, yb-1), ch, f, (248,242,226,70))
    # solid, clean fill
    _draw_glyph(g, (x, yb), ch, f, FILL)
    anchor = (pad + adv/2.0, yb + asc)
    return tile, anchor, adv

def _name_radius(total_adv):
    if total_adv <= NAME_ADV_LO: return NAME_R_MAX
    if total_adv >= NAME_ADV_HI: return NAME_R_MIN
    t = (total_adv - NAME_ADV_LO) / float(NAME_ADV_HI - NAME_ADV_LO)
    return NAME_R_MAX + t*(NAME_R_MIN - NAME_R_MAX)

def render_name(name, size_mul=1.0, dy=0, dx=0, arc=1.0, kern=0.0, gaps=None):
    name = glyphs.clusters(unicodedata.normalize('NFC', name).upper())
    if not name:
        return Image.new('RGBA', (W, H), (0,0,0,0))
    arc = max(0.2, float(arc))
    # kern: extra letter spacing in em, on top of NAME_TRACK (the Kerning slider)
    kern = min(0.4, max(-0.15, float(kern or 0)))
    # gaps: {index: em} -- extra space after letter i only (the per-letter
    # kerning behind the gear); keys arrive as strings from JSON
    gap = [0.0] * len(name)
    for k, v in (gaps or {}).items():
        try:
            i, v = int(k), float(v)
        except (TypeError, ValueError):
            continue
        if 0 <= i < len(name) - 1:
            gap[i] = min(0.5, max(-0.3, v))
    arc_cx = NAME_ARC_CX + int(dx)
    start = max(24, int(round(NAME_SIZE_MAX * size_mul)))
    stop = min(start - 1, max(20, int(round(58 * size_mul))))
    bottom_y = NAME_BOTTOM_Y + int(dy)
    for size in range(start, stop, -1):
        f = ImageFont.truetype(DUM, size)
        track = (NAME_TRACK + kern) * size
        advs = [glyph_adv(c, f) + track + g * size for c, g in zip(name, gap)]
        total_adv = sum(advs)
        R = _name_radius(total_adv) / arc     # arc>1 curves more, arc<1 flattens
        if total_adv / R <= NAME_SPAN_MAX * max(1.0, arc):
            break
    asc, desc = f.getmetrics()
    # pure advance-based placement — the kerned font bakes its spacing into the
    # glyph advances, so no optical correction pass is needed
    starts = [0.0]
    for i in range(len(name)-1):
        starts.append(starts[-1] + advs[i])
    # a per-letter gap is space AFTER the letter, so it stays out of the centre
    centers = [starts[i] + (advs[i] - gap[i] * f.size)/2.0 for i in range(len(name))]
    total = starts[-1] + advs[-1]
    mid = total/2.0
    arc_cy = bottom_y - R                  # keep bottom-centre fixed at bottom_y
    canvas = Image.new('RGBA', (W, H), (0,0,0,0))
    for ch, c in zip(name, centers):
        ang = math.pi/2 - (c - mid)/R
        if ch == ' ':
            continue
        Px = arc_cx + R*math.cos(ang)
        Py = arc_cy + R*math.sin(ang)
        tile, anchor, _ = glyph_tile(ch, f, asc, desc)
        ax, ay = anchor
        D = int(2*max(ax, ay, tile.width-ax, tile.height-ay)) + 6
        sq = Image.new('RGBA', (D, D), (0,0,0,0))
        sq.alpha_composite(tile, (int(D/2-ax), int(D/2-ay)))
        rot_deg = 90 - math.degrees(ang)
        sq = sq.rotate(rot_deg, resample=Image.BICUBIC, center=(D/2, D/2))
        canvas.alpha_composite(sq, (int(Px - D/2), int(Py - D/2)))
    return canvas

ART_NAME_MARGIN = 4    # desired clear gap between icon bottom and name top
ART_MIN_TOP     = 340  # never let an icon rise into the ability-text band

def place_art(canvas, art_path, name_mask=None, dx=0, dy=0, scale=1.0, rot=0):
    # a path, or an icon web_render.py has already opened and trimmed
    art = art_path if isinstance(art_path, Image.Image) else autocrop(Image.open(art_path).convert('RGBA'))
    w, h = art.size
    import math as _m
    s = _m.sqrt(ART_AREA / float(w*h))   # equal visual area for every icon
    if h*s > ART_H_MAX: s = ART_H_MAX/float(h)
    if w*s > ART_W_MAX: s = ART_W_MAX/float(w)
    s *= float(scale)                    # user scale applied on top of the caps
    art = art.resize((max(1,int(w*s)), max(1,int(h*s))), Image.LANCZOS)
    if float(rot) != 0:
        art = art.rotate(-float(rot), expand=True, resample=Image.BICUBIC)
    left = ART_CX - art.width//2 + int(dx)
    top  = ART_CY - art.height//2 + int(dy)
    manual = (int(dx) != 0 or int(dy) != 0 or float(scale) != 1.0 or float(rot) != 0)
    if name_mask is not None and not manual:            # nudge up only if it overlaps the name
        am = _np.array(art)[:,:,3] > 40
        shift = 0
        for cx in range(am.shape[1]):
            col = _np.where(am[:, cx])[0]
            if not len(col): continue
            gx = left + cx
            if 0 <= gx < name_mask.shape[1]:
                ncol = _np.where(name_mask[:, gx])[0]
                if len(ncol):
                    ov = (top + col.max()) - (ncol.min() - ART_NAME_MARGIN)
                    if ov > shift: shift = ov
        if shift > 0:
            top = max(ART_MIN_TOP, top - int(shift))
    canvas.alpha_composite(art, (left, top))

def make(name, ability, art_path, out):
    c = FRAME.copy()
    name_layer = render_name(name)
    name_mask = _np.array(name_layer)[:, :, 3] > 40
    place_art(c, art_path, name_mask)
    c.alpha_composite(render_ability(ability))
    c.alpha_composite(name_layer)
    c.save(out); print("saved", out)

if __name__ == '__main__':
    import os; os.makedirs('tokens', exist_ok=True)
    data = {e['name']: e for e in json.load(open('/mnt/user-data/uploads/Necrovitality__1_.json')) if isinstance(e,dict) and e.get('name')}
    for nm in ['Locksmith','Chupacabra']:
        e = data[nm]; make(nm, e['ability'], f'art/{nm.lower()}.png', f'tokens/token_{nm.lower()}.png')
