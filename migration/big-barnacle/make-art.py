# The Big Barnacle's art for its page, all from icon.webp (the meme's icon):
#   assets/big-barnacle/icon-v1.webp   the page's icon, as it is
#   assets/big-barnacle/skin-v1.webp   the crab, larger, without the white rim
#   assets/big-barnacle/relief-v1.webp its relief (r, g: slope; b: height), which
#                                      is what lets big-barnacle.js light it
#   claw.png (here)                    the big claw as line art, for Icon Forge
#                                      (the badge icon)
#   python3 migration/big-barnacle/make-art.py     (needs numpy, scipy, Pillow)
# Cached for a year: a changed picture takes a new number (V, and big-barnacle.js).
import os
import shutil
import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage as nd

V = 'v1'
HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, '../../assets/big-barnacle/')
CROP = (80, 70, 520, 520)     # big-barnacle.js measures its joints in this box
K = 4

icon = Image.open(os.path.join(HERE, 'icon.webp')).convert('RGBA')
shutil.copyfile(os.path.join(HERE, 'icon.webp'), OUT + 'icon-%s.webp' % V)
im = icon.crop(CROP)
im = im.resize((im.width * K, im.height * K), Image.BICUBIC)
a = np.asarray(im).astype(np.float32) / 255
rgb, alpha = a[..., :3], a[..., 3]


def soft(mask, sigma, lo=.35, hi=.65):
    m = np.clip((nd.gaussian_filter(mask.astype(np.float32), sigma) - lo) / (hi - lo), 0, 1)
    return m * m * (3 - 2 * m)


core = nd.binary_fill_holes(alpha > .93) & (alpha > .6)
depth = nd.distance_transform_edt(core)
body = soft(depth > 2.3 * K, 2.2)                       # the white rim is about 2px
cream = soft((rgb[..., 1] / np.maximum(rgb[..., 0], .05) > .55) & (depth > 2.3 * K), 2.0)

# colour: carried outwards past the edge, so the edge never picks up the rim
rng = np.random.default_rng(7)
grain = sum(nd.gaussian_filter(rng.standard_normal(alpha.shape), s) * s * w for s, w in ((1, .5), (3, .8), (8, 1)))
grain /= grain.std()
red = rgb * (1 - cream[..., None])
inside = (depth > 3.2 * K) & (cream < .05)
at = nd.distance_transform_edt(~inside, return_distances=False, return_indices=True)
red = nd.gaussian_filter(rgb[at[0], at[1]], (1.5, 1.5, 0))
pale = np.array([.93, .89, .80]) * (1 + .035 * grain[..., None])
skin = red * (1 + .10 * grain[..., None]) * (1 - cream[..., None]) + pale * cream[..., None]
out = np.dstack([np.clip(skin, 0, 1), body])
Image.fromarray((out * 255).round().astype(np.uint8)).save(OUT + 'skin-%s.webp' % V, quality=84, method=6, exact=True)

# relief: a dome over every limb, the pale shell standing proud of the red
R = 95
d = np.minimum(nd.distance_transform_edt(body > .5), R) / R
h = np.sqrt(1 - (1 - d) ** 2) * R
h = nd.gaussian_filter(h, 7) + 9 * nd.gaussian_filter(cream, 3.5) + 1.1 * grain * (1 - .6 * cream)
gy, gx = np.gradient(h)
n = np.dstack([np.clip(.5 - gx * .28, 0, 1), np.clip(.5 + gy * .28, 0, 1), np.clip(h / h.max(), 0, 1)])
n[depth == 0] = (.5, .5, 0)
relief = Image.fromarray((n * 255).round().astype(np.uint8))
relief.resize((im.width // 2, im.height // 2), Image.LANCZOS).save(OUT + 'relief-%s.webp' % V, quality=86, method=6)

# the big claw alone, black on white
poly = [(490, 130), (600, 60), (1250, 60), (1250, 700), (1046, 738), (955, 752), (850, 744), (838, 690), (735, 530), (560, 440), (490, 300)]
cut = Image.new('L', im.size, 0)
ImageDraw.Draw(cut).polygon([(x * K / 3, y * K / 3) for x, y in poly], fill=255)
keep = (np.asarray(cut) > 0) * body
ink = np.clip(1 - keep * (1 - cream), 0, 1)
ys, xs = np.nonzero(keep > .5)
pad = 30
claw = Image.fromarray((ink * 255).astype(np.uint8)).crop((xs.min() - pad, ys.min() - pad, xs.max() + pad, ys.max() + pad))
claw.save(os.path.join(HERE, 'claw.png'), optimize=True)
for f in sorted(os.listdir(OUT)):
    print(f, os.path.getsize(OUT + f) // 1024, 'KB', Image.open(OUT + f).size)
