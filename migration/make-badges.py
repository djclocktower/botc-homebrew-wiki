#!/usr/bin/env python3
"""Print each automatic badge's condition on its picture.

    python3 migration/make-badges.py        (needs Pillow and node)

Reads the wording from worker/badges.js and the art without it from
migration/badge-art/, and writes assets/badges/{id}-{level}.webp. Run it after
changing a condition, raise BADGE_ART_V in worker/badges.js, then run the
asset build."""
import json, os, subprocess
from multiprocessing import Pool
from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FONT = os.path.join(ROOT, 'assets/tokens/fonts/dumbledor2.ttf')
INK, SIDE, SCALE = (242, 232, 209), 480, 4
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
            if any(b < a * .72 for a, b in zip(w, w[1:])) or any(l.split()[-1].isdigit() and len(l.split()) == 1 for l in lines):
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


def draw(art, text):
    n = SIDE * SCALE
    r = n / 2
    (size, lines), cap = layout(text)
    f = ImageFont.truetype(FONT, round(size * r))
    ink = Image.new('L', (n, n))
    d = ImageDraw.Draw(ink)
    y = r + (TOP + BOTTOM) / 2 * r - size * r * (LEAD * (len(lines) - 1) + cap) / 2 + cap * size * r
    for i, line in enumerate(lines):
        d.text((r, y + i * LEAD * size * r), line, font=f, fill=255, anchor='ms', stroke_width=SCALE * .4, stroke_fill=255)
    shade = ink.filter(ImageFilter.GaussianBlur(3 * SCALE)).point(lambda v: min(150, int(v * 1.1)))
    near = ImageChops.offset(ink.filter(ImageFilter.GaussianBlur(SCALE)), SCALE, SCALE).point(lambda v: int(v * .5))
    out = art.resize((n, n), Image.LANCZOS)
    alpha = out.getchannel('A')
    for mask, colour in ((shade, (0, 0, 0)), (near, (0, 0, 0)), (ink, INK)):
        out.paste(Image.new('RGBA', (n, n), colour + (255,)), (0, 0), mask)
    out.putalpha(alpha)
    return out.resize((SIDE, SIDE), Image.LANCZOS), lines


def one(job):
    name, text = job
    art = Image.open(os.path.join(ROOT, 'migration/badge-art', name)).convert('RGBA')
    im, lines = draw(art, text)
    im.save(os.path.join(ROOT, 'assets/badges', name), quality=88, method=6)
    return name + ' ' + ' / '.join(lines)


def main():
    js = "import('%s/worker/badges.js').then(m => console.log(JSON.stringify(m.AUTO_BADGES)))" % ROOT
    badges = json.loads(subprocess.check_output(['node', '-e', js]))
    jobs = [('%s-%s.webp' % (b['id'], level), text) for b in badges for level, text in b['text'].items()]
    with Pool(min(4, os.cpu_count() or 1)) as pool:
        for line in pool.imap(one, jobs):
            print(line)


if __name__ == '__main__':
    main()
