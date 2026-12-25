"""
web_render.py — parameterized wrapper around the existing token toolkit.

Per-TOKEN rendering reuses gen/deco/reminder UNCHANGED (pixel-identical to the
desktop sets). The two things that are NEW here, because they don't exist in the
toolkit, are:
  1. margin exposed as a parameter (was a hardcoded constant in build_necro_margin)
  2. the whole sheet-packing / pagination / PDF layer (no sheet code shipped in the zip)

Public API (what the Pyodide bridge will call):
  render_character_token(entry, art_path, char_margin=1.05) -> RGBA Image
  render_reminder_token(art_path, text, rem_margin=1.10)     -> RGBA Image
  build_token_set(data, art_resolver, char_margin, rem_margin) -> (char_imgs, rem_imgs)
  pack_sheets(tokens, kind, opts) -> [RGBA page Images]
  sheets_to_png(pages) / sheets_to_pdf(pages) -> bytes
"""
import io, re, math, json, os, struct, sys, hashlib, zlib
import numpy as np
from PIL import Image
import gen, deco, reminder, glyphs

MM_PER_IN = 25.4
PAPER = {                       # (width_mm, height_mm), portrait
    'A4':     (210.0, 297.0),
    'Letter': (215.9, 279.4),
}

def slug(n):
    return re.sub(r'[^a-z0-9]+', '-', n.lower()).strip('-')

# ----------------------------------------------------------------------------
# PER-TOKEN RENDER  (margin + adjustments parameterized; toolkit defaults = pixel-identical)
# ----------------------------------------------------------------------------
ADJ_DEFAULTS = dict(
    bg_dx=0, bg_dy=0, bg_scale=1.0, bg_rot=0,
    icon_dx=0, icon_dy=0, icon_scale=1.0, icon_rot=0,
    leaves='auto', leaf_scale=1.0, leaf_dy=0, leaf_dx=0, leaf_rot=0,
    flower='auto', flower_dx=0, flower_dy=0, flower_scale=1.0, flower_rot=0,
    name_size=1.0, name_dy=0, name_dx=0, name_arc=1.0, name_kern=0.0, name_gaps=None,
    abil_size=1.0, abil_dy=0,
    fn_scale=1.0, fn_dx=0, fn_dy=0, fn_rot=0,
    on_scale=1.0, on_dx=0, on_dy=0, on_rot=0,
    rem_icon_scale=1.0, rem_text_size=1.0,
    all_scale=1.0,
)

# "Everything" in the adjustments: one slider that resizes everything ON the
# token at once; the background is the token itself and never changes.
#   - every piece stays where it is and changes size there: the icon about
#     its own centre (still dodging the name), the ability text re-wrapped to
#     the token's width, the name on its arc, a reminder token's icon and
#     text; it multiplies each one's own size slider (CONTENT_SCALE_KEYS);
#   - the rim pieces (top leaves, night leaves, setup flower) are sized about
#     the point where they meet the edge, so they stay cut off by the rim
#     (deco.frame_for reads all_scale for those).
# The content is clipped to the token's circle, and at 100% none of this
# changes a pixel.
ALL_SCALE_MIN, ALL_SCALE_MAX = 0.5, 1.5
CONTENT_SCALE_KEYS = ('icon_scale', 'abil_size', 'name_size', 'rem_icon_scale', 'rem_text_size')

def _adj(a):
    d = dict(ADJ_DEFAULTS)
    for k, v in (a or {}).items():
        if k in d and v is not None:
            d[k] = v
    try:
        s = float(d.get('all_scale', 1.0))
    except (TypeError, ValueError):
        s = 1.0
    s = min(ALL_SCALE_MAX, max(ALL_SCALE_MIN, s))
    d['all_scale'] = s
    if s != 1.0:
        for k in CONTENT_SCALE_KEYS:
            d[k] = float(d[k]) * s
    return d

def _clip_to_disk(img, disk):
    """Cut anything outside the token's circle (a boolean mask, same size)."""
    a = np.array(img)
    a[:, :, 3] = np.where(disk, a[:, :, 3], 0)
    return Image.fromarray(a)

# ----------------------------------------------------------------------------
# CUSTOM ASSETS (user-uploaded backgrounds / flower / leaves)
# ----------------------------------------------------------------------------
_ASSET_ORIG = {}

def _fit_into(img, ref):
    """Scale img to fit inside ref's box, preserving aspect ratio.
    The transparent margin is trimmed first: a leaf drawn small on a big
    canvas would otherwise shrink with the canvas to a few pixels."""
    box = img.getchannel('A').getbbox()
    if box:
        img = img.crop(box)
    s = min(ref.width / float(img.width), ref.height / float(img.height))
    return img.resize((max(1, int(img.width*s)), max(1, int(img.height*s))), Image.LANCZOS)

def set_asset(kind, path):
    img = Image.open(path).convert('RGBA')
    if kind == 'token_bg':
        _ASSET_ORIG.setdefault('token_bg', deco.BARE)
        deco.BARE = img.resize(_ASSET_ORIG['token_bg'].size, Image.LANCZOS)
    elif kind == 'rem_bg':
        _ASSET_ORIG.setdefault('rem_bg', reminder.BLANK)
        reminder.BLANK = img.resize(_ASSET_ORIG['rem_bg'].size, Image.LANCZOS)
    elif kind == 'flower':
        _ASSET_ORIG.setdefault('flower', deco.FLOWER)
        deco.FLOWER = _fit_into(img, _ASSET_ORIG['flower'])
    elif kind == 'leaves':
        deco.CUSTOM_TOP = img            # scale handled by _custom_top_scale
    elif kind == 'fn_leaf':
        _ASSET_ORIG.setdefault('fn_leaf', deco.L_FIRST)
        deco.L_FIRST = _fit_into(img, _ASSET_ORIG['fn_leaf'])
    elif kind == 'on_leaf':
        _ASSET_ORIG.setdefault('on_leaf', deco.L_OTHER)
        deco.L_OTHER = _fit_into(img, _ASSET_ORIG['on_leaf'])
    else:
        return json.dumps({'error': 'unknown asset kind'})
    return json.dumps({'ok': True})

def clear_asset(kind):
    if kind == 'leaves':
        deco.CUSTOM_TOP = None
    elif kind == 'token_bg' and 'token_bg' in _ASSET_ORIG:
        deco.BARE = _ASSET_ORIG['token_bg']
    elif kind == 'rem_bg' and 'rem_bg' in _ASSET_ORIG:
        reminder.BLANK = _ASSET_ORIG['rem_bg']
    elif kind == 'flower' and 'flower' in _ASSET_ORIG:
        deco.FLOWER = _ASSET_ORIG['flower']
    elif kind == 'fn_leaf' and 'fn_leaf' in _ASSET_ORIG:
        deco.L_FIRST = _ASSET_ORIG['fn_leaf']
    elif kind == 'on_leaf' and 'on_leaf' in _ASSET_ORIG:
        deco.L_OTHER = _ASSET_ORIG['on_leaf']
    return json.dumps({'ok': True})

def render_character_token(entry, art_path, char_margin=1.05, adj=None):
    a = _adj(adj)
    fn = float(entry.get('firstNight', 0) or 0) > 0
    on = float(entry.get('otherNight', 0) or 0) > 0
    nl = gen.render_name(entry['name'], float(a['name_size']), int(a['name_dy']),
                         int(a['name_dx']), float(a['name_arc']),
                         float(a['name_kern']), a['name_gaps'])
    nm = np.array(nl)[:, :, 3] > 40
    frame = deco.frame_for(first_night=fn, other_night=on,
                           setup=bool(entry.get('setup')),
                           reminders=len(entry.get('reminders', []) or []),
                           name=entry['name'], adj=a, name_mask=nm)
    content = Image.new('RGBA', frame.size, (0, 0, 0, 0))
    gen.place_art(content, art_path, nm,
                  int(a['icon_dx']), int(a['icon_dy']), float(a['icon_scale']),
                  float(a['icon_rot']))
    content.alpha_composite(gen.render_ability(entry['ability'],
                                               float(a['abil_size']), int(a['abil_dy'])))
    content.alpha_composite(nl)
    if float(a['all_scale']) != 1.0:
        content = _clip_to_disk(content, deco._DISK)
    nw, nh = round(frame.width * char_margin), round(frame.height * char_margin)
    big = frame.resize((nw, nh), Image.LANCZOS)
    big.alpha_composite(content, (round(gen.DCX * (char_margin - 1)),
                                  round(gen.DCY * (char_margin - 1))))
    return big

# ----------------------------------------------------------------------------
# PREVIEWS ONLY: WHAT DID NOT CHANGE IS NOT DRAWN AGAIN
# ----------------------------------------------------------------------------
# Moving one slider changes one layer of a token, so the last of each layer is
# kept, one per kind and no more. Nobody lists what a layer depends on: it is
# drawn from _Watched copies of its inputs, which note every value it reads,
# and it is used again only while all of those are the same. What it uses that
# is not a value (the name's outline, all of deco.py's art, the browser's
# letters) must be the very same objects. An icon is compared by its bytes.
# A kept picture must never be drawn on: copy it first.
#
# Sheets and saved tokens never come here: render_character_token() above draws
# them from nothing, and so is a preview if anything below fails.
_kept = {}
KEEP_ART_PX = 2000000                # a bigger icon is used and let go
_NOT_THERE = 'not there'             # no repr() is this

class _Watched:
    """A dict to read from, noting what was read. Anything else a layer tries
    on it (a loop, len) is an error, and the token is drawn from nothing."""
    __iter__ = None
    def __init__(self, src): self.src, self.read = src, {}
    def _note(self, k): self.read[k] = repr(self.src[k]) if k in self.src else _NOT_THERE
    def __getitem__(self, k): self._note(k); return self.src[k]
    def get(self, k, default=None): self._note(k); return self.src.get(k, default)
    def __bool__(self): return True
    def same(self, now): return all((repr(now[k]) if k in now else _NOT_THERE) == v for k, v in self.read.items())

def _keep(kind, make, sources, objects=()):
    objects = (glyphs.version, *objects)
    old = _kept.get(kind)
    if (old and len(old[1]) == len(objects) and all(x is y for x, y in zip(old[1], objects))
            and all(w.same(now) for w, now in zip(old[0], sources))):
        return old[2]
    old = None
    _kept.pop(kind, None)            # let the old one go before making the new
    watched = [_Watched(s) for s in sources]
    out = make(*watched)
    _kept[kind] = (watched, objects, out)
    return out

def _trimmed(img):
    """(the part with anything on it, where it goes), or None for a blank layer."""
    box = img.getchannel('A').getbbox()
    return (img.crop(box), box[:2]) if box else None

def _noting(draw):
    """(what draw() made, the letters it could not draw): a layer used again
    has to report them again."""
    before = set(glyphs.bad)
    glyphs.bad.clear()
    out = draw()
    bad = set(glyphs.bad)
    glyphs.bad.update(before)
    return out, bad

def _name_layer(entry, a):
    img, bad = _noting(lambda: gen.render_name(
        entry['name'], float(a['name_size']), int(a['name_dy']), int(a['name_dx']),
        float(a['name_arc']), float(a['name_kern']), a['name_gaps']))
    return _trimmed(img), np.array(img)[:, :, 3] > 40, bad

def _ability_layer(entry, a):
    img, bad = _noting(lambda: gen.render_ability(entry['ability'], float(a['abil_size']), int(a['abil_dy'])))
    return _trimmed(img), gen.fits, bad

def _frame_layer(entry, a, o, name_mask):
    """The background with its leaves and flower, at the size it is shown."""
    frame = deco.frame_for(first_night=float(entry.get('firstNight', 0) or 0) > 0,
                           other_night=float(entry.get('otherNight', 0) or 0) > 0,
                           setup=bool(entry.get('setup')),
                           reminders=len(entry.get('reminders', []) or []),
                           name=entry['name'], adj=a, name_mask=name_mask)
    cm = o['char_margin']
    return frame.size, frame.resize((round(frame.width * cm), round(frame.height * cm)), Image.LANCZOS)

def _icon(path):
    with open(path, 'rb') as f:
        raw = f.read()
    old = _kept.get('icon')
    if old and old[0] == raw:
        return old[1]
    _kept.pop('icon', None)
    img = gen.autocrop(Image.open(io.BytesIO(raw)).convert('RGBA'))
    if img.width * img.height <= KEEP_ART_PX:
        _kept['icon'] = (raw, img)
    return img

def _preview_character_token(entry, art_path, char_margin, adj):
    """render_character_token(), the same steps in the same order, from kept layers."""
    a = _adj(adj)
    name, nm, bad_name = _keep('name', _name_layer, (entry, a))
    size, base = _keep('frame', lambda e, d, o: _frame_layer(e, d, o, nm),
                       (entry, a, {'char_margin': char_margin}), (nm, *vars(deco).values()))
    content = Image.new('RGBA', size, (0, 0, 0, 0))
    gen.place_art(content, _icon(art_path), nm,
                  int(a['icon_dx']), int(a['icon_dy']), float(a['icon_scale']),
                  float(a['icon_rot']))
    ability, fits, bad_ability = _keep('ability', _ability_layer, (entry, a))
    for layer in (ability, name):
        if layer:
            content.alpha_composite(*layer)
    if float(a['all_scale']) != 1.0:
        content = _clip_to_disk(content, deco._DISK)
    big = base.copy()
    big.alpha_composite(content, (round(gen.DCX * (char_margin - 1)),
                                  round(gen.DCY * (char_margin - 1))))
    gen.fits = fits
    glyphs.bad.update(bad_name | bad_ability)
    return big

def preview_character_token(entry, art_path, char_margin=1.05, adj=None):
    try:
        return _preview_character_token(entry, art_path, char_margin, adj)
    except Exception:
        _kept.clear()
        glyphs.begin(); gen.fits = True
        return render_character_token(entry, art_path, char_margin, adj)

def _premade_token(path, char_margin=1.05):
    """A finished token image (the wiki's saved art/{slug}-token.png), used in
    place of a generated character token. Normalized to the same canvas
    geometry render_character_token would have produced at this margin — the
    disk-to-width ratio of a saved token is constant, so scaling the image to
    the frame width times the margin puts its disk exactly where pack_sheets
    and the gizmo geometry expect one."""
    img = Image.open(path).convert('RGBA')
    W = deco.BARE.size[0]
    tw = max(1, round(W * char_margin))
    s = tw / float(img.width)
    return img.resize((tw, max(1, round(img.height * s))), Image.LANCZOS)

def render_reminder_token(art_path, text, rem_margin=1.10, adj=None):
    a = _adj(adj)
    base = reminder.BLANK
    content = Image.new('RGBA', base.size, (0, 0, 0, 0))
    reminder.place_icon(content, art_path, 0, 0, float(a['rem_icon_scale']))
    reminder._draw_curved(content, text, reminder.REM_SIZE_MAX, float(a['rem_text_size']))
    if float(a['all_scale']) != 1.0:
        content = _clip_to_disk(content, np.array(base)[:, :, 3] > 0)
    nw, nh = round(base.width * rem_margin), round(base.height * rem_margin)
    big = base.resize((nw, nh), Image.LANCZOS)
    big.alpha_composite(content, (round(reminder.DCX * (rem_margin - 1)),
                                  round(reminder.DCY * (rem_margin - 1))))
    return big

# disk diameter (px) inside a freshly-rendered token canvas, used for packing pitch
def _char_disk_px(char_margin):  return 2.0 * gen.R * char_margin
def _rem_disk_px(rem_margin):    return 2.0 * reminder.DR * rem_margin

# ----------------------------------------------------------------------------
# BUILD A WHOLE SET
# ----------------------------------------------------------------------------
def build_token_set(data, art_resolver, char_margin=1.05, rem_margin=1.10,
                    include_global=True):
    """data: list of character dicts. art_resolver(entry)->path or None."""
    chars, rems = [], []
    for e in data:
        if not (isinstance(e, dict) and e.get('name') and e.get('ability')):
            continue
        art = art_resolver(e)
        if not art:
            continue
        chars.append(render_character_token(e, art, char_margin))
        seq = (e.get('reminders', []) or [])
        if include_global:
            seq = seq + (e.get('remindersGlobal', []) or [])
        seen = [r for i, r in enumerate(seq) if r not in seq[:i]]   # per-char de-dupe, keep order
        for r in seen:
            rems.append(render_reminder_token(art, r, rem_margin))
    return chars, rems

# ----------------------------------------------------------------------------
# SHEET PACKING  (NEW — grid + alternating(offset) grid, pagination)
# ----------------------------------------------------------------------------
DEFAULTS = dict(
    paper='A4', dpi=400, layout='grid',
    page_margin_mm=5.0, pad_mm=2.0,
    char_disk_mm=46.0,   # -> 4 across on A4
    rem_disk_mm=30.0,    # -> 6 across on A4
    bg=(255, 255, 255, 255),
)

def _scaled(img, disk_now_px, disk_target_px):
    s = disk_target_px / disk_now_px
    return img.resize((max(1, round(img.width * s)), max(1, round(img.height * s))), Image.LANCZOS)

def _disk_px(kind, o):
    """(disk in a fresh render, disk as printed), px. o has DEFAULTS in it."""
    if kind == 'char':
        now, mm = _char_disk_px(o.get('char_margin', 1.05)), o['char_disk_mm']
    else:
        now, mm = _rem_disk_px(o.get('rem_margin', 1.10)), o['rem_disk_mm']
    return now, mm * o['dpi'] / MM_PER_IN

# A custom page ('Custom', with paper_w_mm / paper_h_mm). The floor fits one
# character token and the page margins; the ceiling is 17 in (432 mm), which
# takes A3 and Tabloid, and keeps a 400 dpi page inside what the browser can
# hold in memory (a side much past that and the sheet alone runs to hundreds
# of megabytes before the PDF copy is made).
PAPER_MIN_MM, PAPER_MAX_MM = 60.0, 432.0

def paper_mm(o):
    """(width_mm, height_mm) for the page the options ask for."""
    if o.get('paper') == 'Custom':
        def side(v):
            try: v = float(v)
            except (TypeError, ValueError): v = 0.0
            return min(PAPER_MAX_MM, max(PAPER_MIN_MM, v))
        return side(o.get('paper_w_mm')), side(o.get('paper_h_mm'))
    return PAPER.get(o.get('paper'), PAPER['A4'])

def pack_sheets(tokens, kind, opts=None):
    """tokens: list of RGBA Images (already margined). kind: 'char'|'reminder'."""
    o = dict(DEFAULTS); o.update(opts or {})
    pw_mm, ph_mm = paper_mm(o)
    px = lambda mm: mm * o['dpi'] / MM_PER_IN
    PW, PH = round(px(pw_mm)), round(px(ph_mm))
    M = px(o['page_margin_mm']); PAD = px(o['pad_mm'])
    disk_now, disk_t = _disk_px(kind, o)
    toks = tokens if o.get('_sized') else [_scaled(t, disk_now, disk_t) for t in tokens]

    pitch_x = disk_t + PAD
    usable_w = PW - 2 * M
    cols = max(1, int((usable_w + PAD) // pitch_x))

    alt = (o['layout'] == 'alternating')

    # rows that fit per page (token canvas can be taller than the disk via leaf overhang;
    # pitch is disk-based so neighbours nestle, matching the felt-backed look)
    usable_h = PH - 2 * M
    if alt:
        import math as _m
        # hex-nested pitch: offset rows sit in the gaps, keeping the full pad diagonally
        p_hex = _m.sqrt(max(1.0, (disk_t + PAD) ** 2 - (pitch_x / 2.0) ** 2))
        rows_per_page = max(1, int((usable_h - disk_t) // p_hex) + 1)
        pitch_y = p_hex
        # squeeze in one extra row when tokens would still keep clear air diagonally
        if rows_per_page >= 2:
            p_try = (usable_h - disk_t) / rows_per_page
            min_gap = max(2.0, PAD * 0.3)
            if _m.sqrt(p_try ** 2 + (pitch_x / 2.0) ** 2) >= disk_t + min_gap:
                rows_per_page += 1
                pitch_y = p_try
    else:
        pitch_y = disk_t + PAD
        rows_per_page = max(1, int((usable_h + PAD) // pitch_y))

    pages = []
    i, n = 0, len(toks)
    full_row_w = cols * disk_t + (cols - 1) * PAD
    base_start_x = M + (usable_w - full_row_w) / 2.0
    while i < n:
        page = Image.new('RGBA', (PW, PH), o['bg'])
        for r in range(rows_per_page):
            if i >= n:
                break
            row_cols = cols
            x_off = 0.0
            if alt and (r % 2 == 1):
                row_cols = cols - 1            # offset row holds one fewer, nestled in the gaps
                x_off = pitch_x / 2.0
            # centre against the FULL row width (not this row's own, narrower width) so an
            # offset row's tokens land in the gaps of the row above instead of stacking on it
            start_x = base_start_x + x_off
            cy = M + r * pitch_y + disk_t / 2.0
            for c in range(row_cols):
                if i >= n:
                    break
                t = toks[i]; i += 1
                cx = start_x + c * pitch_x + disk_t / 2.0
                page.alpha_composite(t, (round(cx - t.width / 2.0), round(cy - t.height / 2.0)))
        pages.append(page)
    return pages

def sheets_to_png(pages, dpi=400):
    """Return list of PNG bytes (one per page), with DPI metadata."""
    out = []
    for p in pages:
        b = io.BytesIO()
        # A page is white paper, so it is opaque and needs no alpha channel;
        # the colours are the same. A see-through one keeps its alpha.
        opaque = p.mode == 'RGB' or p.convert('RGBA').getchannel('A').getextrema()[0] == 255
        p.convert('RGB' if opaque else 'RGBA').save(
            b, 'PNG', dpi=(dpi, dpi), compress_level=2)   # no dpi: "actual size" prints wrong
        out.append(b.getvalue())
    return out

def sheets_to_pdf(pages, dpi=400):
    """Single multi-page PDF (RGB, white-flattened) at the given DPI."""
    flat = []
    for p in pages:
        bg = Image.new('RGB', p.size, (255, 255, 255))
        bg.paste(p.convert('RGBA'), (0, 0), p.convert('RGBA'))
        flat.append(bg)
    b = io.BytesIO()
    flat[0].save(b, 'PDF', resolution=dpi, save_all=True, append_images=flat[1:])
    return b.getvalue()

# ----------------------------------------------------------------------------
# WEB ENTRY POINTS  (called from JS via Pyodide; art written to FS by the bridge)
# ----------------------------------------------------------------------------
import base64 as _b64

# FINISHED TOKENS, KEPT BETWEEN PRESSES. Changing the paper, the layout or a
# copy count prints the same tokens again, and drawing them is most of the
# work. What must never happen is an old token on a new sheet, so nothing here
# picks what matters; everything counts unless it is named as not counting:
#   - _toolkit_state() is every value in every file of this folder (custom art,
#     the browser's letters, colours, sizes, the stock art), pictures by their
#     pixels. It is taken again at each press, and any difference at all
#     empties the lot.
#   - a token's own key is everything handed to the function that draws it:
#     its whole payload, the bytes of its art file, the margin; and the size
#     it is printed at.
# Anything that goes wrong in here means the token is drawn.
# Kept as the difference from the blank token, which packs to a sixth of the
# size (about 0.4 MB a character, 0.16 MB a reminder at 400 dpi). A run keeps
# only its own tokens, up to KEEP_MAX bytes; what does not fit is drawn again.
KEEP_MAX = 64 * 1024 * 1024
_tokens_kept, _tokens_from, _blanks = {}, None, {}

# The values that change as tokens are drawn and change no picture: what the
# last one reported, and results looked up again by everything they came from.
# A name missing from here costs speed, never a wrong sheet.
_NOT_STATE = {'web_render': ('_tokens_kept', '_tokens_from', '_blanks', '_kept', 'quick'),
              'gen': ('fits', '_tg_cache'),
              'glyphs': ('bad', '_fonts', '_has', '_scaled', '_adv')}
# What _build uses of a payload itself. The rest is the token's.
_NOT_KEY = ('_label', '_count', '_rem')

def _toolkit_state():
    """(a hash of every plain value, and the other things themselves: a
    function or a module counts as changed when it is another one)."""
    h, others, here = hashlib.sha256(), [], os.path.dirname(os.path.abspath(__file__))
    def add(v):
        h.update(type(v).__name__.encode() + b'\0')
        if isinstance(v, Image.Image):
            h.update(repr((v.mode, v.size)).encode()); h.update(v.tobytes())
        elif isinstance(v, np.ndarray):
            h.update(repr((v.dtype.str, v.shape)).encode()); h.update(v.tobytes())
        elif v is None or isinstance(v, (bool, int, float, str, bytes)):
            b = repr(v).encode(); h.update(b'%d ' % len(b) + b)
        elif isinstance(v, (dict, list, tuple, set)):
            h.update(b'%d ' % len(v))
            for x in (sorted(v, key=repr) if isinstance(v, set) else v):
                add(x)
                if isinstance(v, dict): add(v[x])
        else:
            others.append(v)
    for name, m in sorted(sys.modules.items()):
        f = getattr(m, '__file__', None)
        if f and os.path.dirname(os.path.abspath(f)) == here:
            for k, v in list(vars(m).items()):
                if not k.startswith('__') and k not in _NOT_STATE.get(name, ()):
                    add(name + '.' + k); add(v)
    return h.digest(), others

def _check_kept():
    global _tokens_from
    try:
        now = _toolkit_state()
        was, _tokens_from = _tokens_from, now
        if was and was[0] == now[0] and len(was[1]) == len(now[1]) and \
                all(a is b for a, b in zip(was[1], now[1])):
            return
    except Exception:
        _tokens_from = None
    _tokens_kept.clear(); _blanks.clear()

def _blank(kind, margin, now, to, used):
    k = (kind, margin, now, to)
    used.add(k)
    if k not in _blanks:
        b = deco.BARE if kind == 'char' else reminder.BLANK
        b = b.resize((round(b.width * margin), round(b.height * margin)), Image.LANCZOS)
        _blanks[k] = np.asarray(_scaled(b, now, to))
    return _blanks[k]

def _file_hash(path):
    with open(path, 'rb') as fh:
        return hashlib.sha256(fh.read()).hexdigest()

def _token(kind, o, what, draw, used):
    """One token at its printed size, and its (long, letters) marks: the kept
    one when `what` (all it is drawn from) is unchanged, else draw()n."""
    margin = float(o.get('char_margin', 1.05) if kind == 'char' else o.get('rem_margin', 1.10))
    now, to = _disk_px(kind, o)
    key = json.dumps([kind, margin, now, to, what])
    used.add(key)
    try:
        if key in _tokens_kept:
            data, size, plain, marks = _tokens_kept[key]
            a = np.frombuffer(zlib.decompress(data), np.uint8).reshape(size[1], size[0], 4)
            return Image.fromarray(a if plain else a ^ _blank(kind, margin, now, to, used)), marks
    except Exception:
        _tokens_kept.pop(key, None)
    img, marks = draw(margin)
    img = _scaled(img, now, to)
    try:
        a, ref = np.asarray(img), _blank(kind, margin, now, to, used)
        plain = a.shape != ref.shape      # a saved token of another shape
        data = zlib.compress((a if plain else a ^ ref).tobytes(), 1)
        size = lambda: sum(len(v[0]) for v in _tokens_kept.values()) + len(data)
        if size() > KEEP_MAX:
            for k in [k for k in _tokens_kept if k not in used]: del _tokens_kept[k]
        if size() <= KEEP_MAX:
            _tokens_kept[key] = (data, img.size, plain, marks)
    except Exception:
        _tokens_kept.pop(key, None)       # not kept: the next press draws it
    return img, marks

def _build(characters, o, notes=None):
    """notes collects what the reader should be told, by character: 'skipped'
    (no art arrived), 'long' (ability too long to fit), 'letters' (writing
    that could not be drawn properly). The tokens come back at the size they
    are printed at."""
    notes = {} if notes is None else notes
    def note(kind, e):
        who = notes.setdefault(kind, [])
        nm = e.get('_label') or e.get('name') or '?'
        if nm not in who: who.append(nm)
    o = dict(DEFAULTS, **o)
    _check_kept(); used = set()
    inc = bool(o.get('include_global', True))
    chars, rems = [], []
    for e in characters:
        if not isinstance(e, dict):
            continue
        if not (e.get('name') and e.get('ability')):
            note('skipped', e); continue
        art = e.get('_art')
        art_ok = bool(art) and os.path.exists(art)
        # A saved token (the wiki's art/{slug}-token.png, fine-tuned by the
        # character's creator) replaces the GENERATED character token. The
        # reminders still render from the icon, so the icon requirement only
        # relaxes for the character token itself; a premade whose fetch
        # failed simply is not on disk and the generated pipeline runs.
        pm = e.get('_premade')
        pm_ok = bool(pm) and os.path.exists(pm)
        rem_wanted = any(r.get('count', 1) for r in e.get('_rem') or [])
        if not art_ok and (rem_wanted or (not pm_ok and e.get('_count', 1) != 0)):
            note('skipped', e)
        if not art_ok and not pm_ok:
            continue
        a = e.get('_adj') or {}
        art_id = [art, _file_hash(art)] if art_ok else None
        _c = e.get('_count', 1)
        cnt = max(0, min(50, int(1 if _c is None else _c)))
        if cnt > 0:
            if pm_ok:
                img, _ = _token('char', o, ['saved', pm, _file_hash(pm)],
                                lambda m: (_premade_token(pm, m), None), used)
            else:
                own = {k: v for k, v in e.items() if k not in _NOT_KEY}
                def draw(m):
                    glyphs.begin()
                    t = render_character_token(own, art, m, a)
                    return t, (not gen.fits, bool(glyphs.bad))
                img, (long, letters) = _token('char', o, [own, art_id], draw, used)
                if long: note('long', e)
                if letters: note('letters', e)
            chars.extend([img] * cnt)
        if not art_ok:
            continue
        rem_list = e.get('_rem')
        if rem_list is None:                      # legacy payload: derive from reminder arrays
            seq = list(e.get('reminders', []) or [])
            if inc:
                seq += list(e.get('remindersGlobal', []) or [])
            seen = [r for i, r in enumerate(seq) if r not in seq[:i]]
            rem_list = [{'text': r, 'count': 1} for r in seen]
        for r in rem_list:
            _rc = r.get('count', 1)
            rc = max(0, min(50, int(1 if _rc is None else _rc)))
            if rc == 0 or not r.get('text'):
                continue
            def draw_rem(m):
                glyphs.begin()
                t = render_reminder_token(art, r['text'], m, a)
                return t, bool(glyphs.bad)
            rimg, letters = _token('reminder', o, [r['text'], a, art_id], draw_rem, used)
            if letters: note('letters', e)
            rems.extend([rimg] * rc)
    for d in (_tokens_kept, _blanks):
        for k in [k for k in d if k not in used]: del d[k]
    return chars, rems

def _placed_box(deco, draw_fn, fallback):
    """Draw an asset onto a blank token canvas with the real placement code (disk
    clipping included) and return its visible bounding box: {cx,cy,w,h}. Exact, so
    the transform box lands on the art no matter the art's own framing."""
    try:
        canvas = Image.new('RGBA', deco.BARE.size, (0, 0, 0, 0))
        draw_fn(canvas)
        a = np.array(canvas)[:, :, 3] > 30
        ys, xs = np.where(a)
        if len(xs):
            x0, x1, y0, y1 = int(xs.min()), int(xs.max()), int(ys.min()), int(ys.max())
            return {'cx': (x0 + x1) / 2.0, 'cy': (y0 + y1) / 2.0, 'w': float(x1 - x0), 'h': float(y1 - y0)}
    except Exception:
        pass
    return fallback

def geometry():
    """Base geometry of every transformable asset, in token-canvas pixels, so the
    interactive transform tool can place its box over the art. 'frame' assets are
    drawn on the raw canvas; 'content' assets (icon) are composited with the
    char-margin offset (contentRef)."""
    import deco, gen
    W, H = deco.BARE.size
    icon_side = float(int(gen.ART_AREA ** 0.5))
    flower = _placed_box(deco, lambda c: deco._place_flower(c, None, 0, 0, 1.0, 0),
                         {'cx': deco.POS_FLOWER[0] + deco.FLOWER.width / 2.0, 'cy': deco.POS_FLOWER[1] + deco.FLOWER.height / 2.0,
                          'w': float(deco.FLOWER.width), 'h': float(deco.FLOWER.height)})
    fn = _placed_box(deco, lambda c: deco._place_night(c, deco.L_FIRST, deco.FN_CENTER, deco.S_NIGHT),
                     {'cx': float(deco.FN_CENTER[0]), 'cy': float(deco.FN_CENTER[1]), 'w': 190.0, 'h': 140.0})
    on = _placed_box(deco, lambda c: deco._place_night(c, deco.L_OTHER, deco.ON_CENTER, deco.S_NIGHT),
                     {'cx': float(deco.ON_CENTER[0]), 'cy': float(deco.ON_CENTER[1]), 'w': 240.0, 'h': 240.0})
    rep = sorted(deco.REAL_TOP.keys())[0] if deco.REAL_TOP else 3
    leaves = _placed_box(deco, lambda c: deco._reminders(c, rep),
                         {'cx': float(deco._DCX), 'cy': deco.TOP_ANCHOR + 95.0, 'w': W * 0.55, 'h': 190.0})
    assets = {
        'bg':     dict(space='frame',   cx=W / 2.0, cy=H / 2.0, w=float(W), h=float(H)),
        'icon':   dict(space='content', cx=float(gen.ART_CX), cy=float(gen.ART_CY), w=icon_side, h=icon_side),
        'flower': dict(space='frame',   **flower),
        'leaves': dict(space='frame',   **leaves),
        'fn':     dict(space='frame',   **fn),
        'on':     dict(space='frame',   **on),
    }
    return json.dumps({'canvas': [W, H], 'contentRef': [float(gen.DCX), float(gen.DCY)],
                       'disk': [float(deco._DCX), float(deco._DCY), float(deco._R)], 'assets': assets})

# the browser's letters (see glyphs.py), asked for by the worker before a render
missing_glyphs = glyphs.missing
add_glyphs = glyphs.add

def _quick_png(img):
    """A PNG with nothing squeezed. Squeezing was most of what a preview cost,
    for a picture that never leaves the page. Same pixels, bigger file."""
    img = img.convert('RGBA')
    w, h = img.size
    rows = np.zeros((h, w * 4 + 1), np.uint8)              # each row: filter 0, then its pixels
    rows[:, 1:] = np.frombuffer(img.tobytes(), np.uint8).reshape(h, w * 4)
    def chunk(kind, data):
        return struct.pack('>I', len(data)) + kind + data + struct.pack('>I', zlib.crc32(data, zlib.crc32(kind)))
    return (b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 6, 0, 0, 0))
            + chunk(b'IDAT', zlib.compress(rows.tobytes(), 0)) + chunk(b'IEND', b''))

quick = b''                          # the picture of the last preview asked for with opts.quick

def web_preview(entry_json, opts_json):
    global quick
    e = json.loads(entry_json); o = json.loads(opts_json)
    art = e.get('_art')
    art_ok = bool(art) and os.path.exists(art)
    # Same rule as _build: a saved token stands in for the generated one.
    # ignore_premade is the per-token editor's door — it edits the GENERATED
    # token, so previewing the premade there would make every slider a no-op.
    pm = None if o.get('ignore_premade') else e.get('_premade')
    pm_ok = bool(pm) and os.path.exists(pm)
    a = e.get('_adj') or {}
    glyphs.begin(); gen.fits = True
    if o.get('kind') == 'reminder' and e.get('_remText'):
        if not art_ok:
            return json.dumps({'error': 'art-missing'})
        img = render_reminder_token(art, e['_remText'], float(o.get('rem_margin', 1.10)), a)
    elif pm_ok:
        img = _premade_token(pm, float(o.get('char_margin', 1.05)))
    else:
        if not art_ok:
            return json.dumps({'error': 'art-missing'})
        draw = preview_character_token if o.get('quick') else render_character_token
        img = draw(e, art, float(o.get('char_margin', 1.05)), a)
    sc = float(o.get('preview_scale', 0.42))
    img = img.resize((max(1, round(img.width*sc)), max(1, round(img.height*sc))), Image.LANCZOS)
    out = {'long': not gen.fits, 'letters': bool(glyphs.bad)}
    if o.get('quick'):               # shown and thrown away: the worker takes the bytes
        quick = _quick_png(img)
    else:                            # kept (saved to a page): a proper, small PNG
        b = io.BytesIO(); img.convert('RGBA').save(b, 'PNG')
        out['png'] = _b64.b64encode(b.getvalue()).decode()
    return json.dumps(out)

def take_quick():
    global quick
    b, quick = quick, b''
    return b

def web_sheets(chars_json, opts_json):
    characters = json.loads(chars_json); o = json.loads(opts_json)
    notes = {}
    chars, rems = _build(characters, o, notes)
    o['_sized'] = True
    fmt = o.get('format', 'png'); dpi = int(o.get('dpi', 400))
    cpages = pack_sheets(chars, 'char', o) if (o.get('want_char', True) and chars) else []
    rpages = pack_sheets(rems, 'reminder', o) if (o.get('want_rem', True) and rems) else []
    files = []
    def add(name, mime, data): files.append({'name': name, 'mime': mime, 'b64': _b64.b64encode(data).decode()})
    if fmt == 'pdf':
        if cpages: add('character_tokens.pdf', 'application/pdf', sheets_to_pdf(cpages, dpi))
        if rpages: add('reminder_tokens.pdf', 'application/pdf', sheets_to_pdf(rpages, dpi))
    else:
        for i, b in enumerate(sheets_to_png(cpages, dpi)): add(f'character_tokens_{i+1}.png', 'image/png', b)
        for i, b in enumerate(sheets_to_png(rpages, dpi)): add(f'reminder_tokens_{i+1}.png', 'image/png', b)
    # small page previews for the thumbnail strip — ALWAYS, so PDF output previews too
    thumbs = []
    for label, pages in (('character', cpages), ('reminder', rpages)):
        for i, p in enumerate(pages):
            tw = 560
            t = p.convert('RGB').resize((tw, max(1, round(p.height * tw / p.width))), Image.LANCZOS)
            b = io.BytesIO(); t.save(b, 'PNG')
            thumbs.append({'name': f'{label}_{i+1}', 'b64': _b64.b64encode(b.getvalue()).decode()})
    return json.dumps({'files': files, 'thumbs': thumbs, 'notes': notes,
                       'counts': {'char': len(chars), 'rem': len(rems),
                       'char_pages': len(cpages), 'rem_pages': len(rpages)}})
