"""Icon Forge's gold, silver and bronze sheets.

Every official sheet is one grain in a different colour, so the metals are
that grain too: brown.png (the widest range of tones) with its top-to-bottom
shading taken out, a soft diagonal sheen put in its place, and the tones
mapped onto a metal's colours. Pillow and numpy only.

    python3 migration/make-metal-textures.py [out folder]

The sheets are cached for a year, so a changed one needs a new filename.
"""
import os
import sys

import numpy as np
from PIL import Image

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
TEX = os.path.join(ROOT, 'assets', 'iconforge', 'textures')

# tone 0..1 -> colour, darkest first
METALS = {
    'gold':   [(0, '4a2a08'), (.22, '7d4e10'), (.45, 'b9831f'), (.65, 'dcb044'), (.84, 'f4da85'), (1, 'fff7d6')],
    'silver': [(0, '2c2f34'), (.22, '4e5258'), (.45, '7a7f86'), (.65, 'a5aab0'), (.84, 'd6d9dd'), (1, 'ffffff')],
    'bronze': [(0, '2c1209'), (.22, '5a2a14'), (.45, '95512a'), (.65, 'bd7541'), (.84, 'e2a674'), (1, 'fbdcb9')],
}


def grain():
    """The sheet's own marks, centred on 0, with the overall shading gone."""
    a = np.asarray(Image.open(os.path.join(TEX, 'brown.png')).convert('RGB'), float) / 255
    lum = a @ [.299, .587, .114]
    h, w = lum.shape
    y, x = np.mgrid[0:h, 0:w]
    x, y = x / w - .5, y / h - .5
    fit = np.stack([np.ones(lum.size), x.ravel(), y.ravel()], 1)
    plane = fit @ np.linalg.lstsq(fit, lum.ravel(), rcond=None)[0]
    g = lum - plane.reshape(h, w)
    return g / g.std(), x, y


def sheen(x, y):
    """Broad light and dark bands across the sheet, uneven as beaten metal is."""
    d = x * .8 + y * .6 + .035 * np.sin(5 * (y - x))
    return .62 * np.sin(2 * np.pi * d * 1.55 + .5) + .38 * np.sin(2 * np.pi * d * 3.3 + 1.9)


def main(out):
    g, x, y = grain()
    # the worn patches bite harder than the bare metal shines
    tone = np.clip(.55 + .15 * np.where(g < 0, g * 1.15, g * .85) + .13 * sheen(x, y), 0, 1)
    for name, ramp in METALS.items():
        at = [t for t, _ in ramp]
        rgb = np.stack([np.interp(tone, at, [int(c[i:i + 2], 16) for _, c in ramp]) for i in (0, 2, 4)], -1)
        Image.fromarray(rgb.round().astype('uint8')).save(os.path.join(out, name + '.png'), optimize=True)


main(sys.argv[1] if len(sys.argv) > 1 else TEX)
