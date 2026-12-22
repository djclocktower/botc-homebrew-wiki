#!/usr/bin/env python3
"""Draw the badges: a coloured token, the icon, the name along the bottom and
the condition above it.

    python3 migration/make-badges.py [id ...]      (needs Pillow, numpy, node)

Reads the list from worker/badges.js, the blank tokens from
migration/badge-art/{colour}-{level}.webp and the icons from
migration/badge-art/icons/{id}-{level}.webp (Icon Forge, in the metal of the
level; where each picture came from is icons/README.md). Writes
assets/badges/{id}-{level}.webp. Afterwards raise BADGE_ART_V in
worker/badges.js and run the asset build."""
import json, os, subprocess, sys
from multiprocessing import Pool
import numpy as np
from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FONT = os.path.join(ROOT, 'assets/tokens/fonts/dumbledor2.ttf')
INK, SIDE, SCALE = (242, 232, 209), 480, 3
# The part of the round the words may fill, in radii from the centre.
TOP, BOTTOM, EDGE, BIGGEST, LEAD = -.79, -.24, .83, .165, 1.14


def breaks(words, k):
    if k == 1:
        yield [' '.join(words)]
        return
    for i in range(1, len(words) - k + 2):
        for rest in breaks(words[i:], k - 1):
            yield [' '.join(words[:i])] + rest


def layout(text):
    """The line breaks that let the words be largest: (size in radii, lines)."""
    f = ImageFont.truetype(FONT, 400)
    cap = -f.getbbox('H', anchor='ls')[1] / 400
    best = (0, 0, None)
    words = text.split()
    for k in range(1, min(4, len(words)) + 1):
        for lines in breaks(words, k):
            w = [f.getlength(l) / 400 for l in lines]
            # Lines widen with the round, near enough, and a number keeps its noun.
            if any(b < a * .66 for a, b in zip(w, w[1:])) or any(l.split()[-1].isdigit() and len(l.split()) == 1 for l in lines):
                continue
            lo, hi = 0, BIGGEST
            for _ in range(20):
                s = (lo + hi) / 2
                h = s * (LEAD * (k - 1) + cap)
                y = (TOP + BOTTOM) / 2 - h / 2
                ok = h <= BOTTOM - TOP
                for i in range(k):
                    far = max(abs(y + i * LEAD * s), abs(y + i * LEAD * s + cap * s))
                    ok = ok and far < EDGE and w[i] * s / 2 <= (EDGE ** 2 - far ** 2) ** .5
                lo, hi = (s, hi) if ok else (lo, s)
            score = lo * (.97 ** k) * (.93 ** sum(b < a for a, b in zip(w, w[1:])))
            if score > best[0]:
                best = (score, lo, lines)
    return best[1:], cap


def curved(name, n):
    """The name along the bottom rim, as a mask n across."""
    f = ImageFont.truetype(FONT, 220)
    strip = Image.new('L', (int(f.getlength(name)) + 60, 300))
    d = ImageDraw.Draw(strip)
    d.text((30, 200), name, font=f, fill=255, anchor='ls', stroke_width=4, stroke_fill=255)
    cap = -f.getbbox('H', anchor='ls')[1]
    left, _, right, _ = strip.getbbox()
    t = np.asarray(strip.crop((left, 0, right, 300)), np.float32)
    size = min(.170 / cap, 2.12 / t.shape[1])
    q = (np.arange(n) + .5) / n * 2 - 1
    x, y = np.meshgrid(q, q)
    r = np.hypot(x, y)
    # Unroll the ring the letters stand on back onto the straight strip.
    v = (r - .738) / size + 200 - cap / 2
    u = np.arctan2(x, y) * .738 / size + t.shape[1] / 2
    out = np.zeros((n, n), np.float32)
    ok = (u >= 0) & (u < t.shape[1] - 1) & (v >= 0) & (v < 299)
    ui, vi = u[ok].astype(int), v[ok].astype(int)
    fu, fv = u[ok] - ui, v[ok] - vi
    out[ok] = ((t[vi, ui] * (1 - fu) + t[vi, ui + 1] * fu) * (1 - fv) +
               (t[vi + 1, ui] * (1 - fu) + t[vi + 1, ui + 1] * fu) * fv)
    return Image.fromarray(out.round().astype('uint8'))


def draw(art, icon, name, text):
    n = SIDE * SCALE
    r = n / 2
    out = art.resize((n, n), Image.LANCZOS)
    alpha = out.getchannel('A')
    (size, lines), cap = layout(text)
    f = ImageFont.truetype(FONT, round(size * r))
    ink = curved(name.upper(), n)
    d = ImageDraw.Draw(ink)
    y = r + (TOP + BOTTOM) / 2 * r - size * r * (LEAD * (len(lines) - 1) + cap) / 2 + cap * size * r
    for i, line in enumerate(lines):
        d.text((r, y + i * LEAD * size * r), line, font=f, fill=255, anchor='ms', stroke_width=SCALE * .4, stroke_fill=255)
    black = Image.new('RGBA', (n, n), (0, 0, 0, 255))
    shade = ink.filter(ImageFilter.GaussianBlur(3 * SCALE)).point(lambda v: min(150, int(v * 1.1)))
    near = ImageChops.offset(ink.filter(ImageFilter.GaussianBlur(SCALE)), SCALE, SCALE).point(lambda v: int(v * .5))
    out.paste(black, (0, 0), shade)
    out.paste(black, (0, 0), near)
    out.paste(Image.new('RGBA', (n, n), INK + (255,)), (0, 0), ink)
    w, h = icon.size
    k = min(.70 * r / (w * h) ** .5, .96 * r / w, .72 * r / h)
    icon = icon.resize((round(w * k), round(h * k)), Image.LANCZOS)
    at = (round(r - icon.width / 2), round(r * 1.17 - icon.height / 2))
    drop = Image.new('L', (n, n))
    drop.paste(icon.getchannel('A'), (at[0] + SCALE * 2, at[1] + SCALE * 2))
    out.paste(black, (0, 0), drop.filter(ImageFilter.GaussianBlur(3 * SCALE)).point(lambda v: int(v * .45)))
    out.alpha_composite(icon, at)
    out.putalpha(alpha)
    return out.resize((SIDE, SIDE), Image.LANCZOS), lines


def one(job):
    b, level = job
    art = os.path.join(ROOT, 'migration/badge-art')
    base = Image.open(os.path.join(art, '%s-%s.webp' % (b['colour'], level))).convert('RGBA')
    icon = Image.open(os.path.join(art, 'icons', '%s-%s.webp' % (b['id'], level))).convert('RGBA')
    im, lines = draw(base, icon, b['name'], b['text'][level])
    name = '%s-%s.webp' % (b['id'], level)
    im.save(os.path.join(ROOT, 'assets/badges', name), quality=86, method=6)
    return name + ' ' + ' / '.join(lines)


def main():
    js = "import('%s/worker/badges.js').then(m => console.log(JSON.stringify(m.BADGES)))" % ROOT
    badges = json.loads(subprocess.check_output(['node', '-e', js]))
    jobs = [(b, level) for b in badges if not sys.argv[1:] or b['id'] in sys.argv[1:] for level in b['steps']]
    with Pool(min(4, os.cpu_count() or 1)) as pool:
        for line in pool.imap(one, jobs):
            print(line)


if __name__ == '__main__':
    main()
