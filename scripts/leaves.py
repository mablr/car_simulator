"""Grows sprays and clumps of foliage from photographed CC0 leaves (ambientCG) and packs them into one picture.
Usage: python3 scripts/leaves.py <folder with an unpacked 1K-PNG download per leaf set>   (needs numpy and Pillow 11.3 or later)
  leaves.avif     colour, five sorts side by side, growing upwards: a spray above, a mass of them below.
                  Plane, lime, hornbeam, pine; last a palm frond above and hanging gum leaves below
  leaves.nr.avif  red, blue: slope of the surface; green: where there is a leaf
"""
import math
import random
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

random.seed(11)
FROM = Path(sys.argv[1])
TO = Path(__file__).parent.parent / 'public' / 'textures'
TILE, FINE = 512, 2
SIZE = TILE * FINE
# What would reach the rim is left out, or a crown would show straight cuts
RIM = 5 * FINE
# Which way the tip points in the scan, how long a leaf is beside its spray, and the tone aimed for (sRGB)
KINDS = [
    ('LeafSet010', 0, 0.135, (92, 114, 53)),   # plane, maple
    ('LeafSet023', 90, 0.115, (86, 111, 55)),  # lime
    ('LeafSet014', 0, 0.105, (80, 102, 45)),  # hornbeam, beech
]


def leaves_of(name, turn, tone):
    """Single leaves, cut out and turned upright: colour, slope, cover"""
    part = lambda p: Image.open(FROM / name / f'{name}_1K-PNG_{p}.png')
    colour, normal, mask = part('Color').convert('RGB'), part('NormalGL').convert('RGB'), part('Opacity').convert('L')
    if turn:
        colour, normal, mask = (p.transpose(Image.ROTATE_90) for p in (colour, normal, mask))
    solid = np.asarray(mask) > 127
    seen = np.zeros_like(solid)
    found = []
    mean = np.asarray(colour, dtype=np.float32)[np.asarray(mask) > 200].mean(0)
    gain = np.array(tone) / mean
    for y0, x0 in zip(*np.nonzero(solid[::8, ::8])):
        if seen[y0 * 8, x0 * 8]:
            continue
        stack, own = [(y0 * 8, x0 * 8)], []
        seen[stack[0]] = True
        while stack:
            y, x = stack.pop()
            own.append((y, x))
            for a, b in ((y - 1, x), (y + 1, x), (y, x - 1), (y, x + 1)):
                if 0 <= a < solid.shape[0] and 0 <= b < solid.shape[1] and solid[a, b] and not seen[a, b]:
                    seen[a, b] = True
                    stack.append((a, b))
        if len(own) < 4000:
            continue
        at = np.array(own)
        (t, l), (b, r) = at.min(0), at.max(0) + 1
        only = np.zeros((b - t, r - l), dtype=np.float32)
        only[at[:, 0] - t, at[:, 1] - l] = 1
        rgb = np.asarray(colour, dtype=np.float32)[t:b, l:r] * gain
        slope = np.asarray(normal, dtype=np.float32)[t:b, l:r, :2] / 127.5 - 1
        if turn:
            slope = np.dstack([-slope[..., 1], slope[..., 0]])
        # The two halves fold up along the middle
        half = np.linspace(-1, 1, r - l)[None, :]
        slope[..., 0] = slope[..., 0] * 0.7 + 0.34 * np.sign(half) * np.minimum(1, np.abs(half) * 6)
        # Halved until about the size it is drawn at, so nothing is skipped
        whole = np.dstack([rgb, slope, only])
        while whole.shape[0] > 260:
            h, w = whole.shape[0] // 2 * 2, whole.shape[1] // 2 * 2
            whole = whole[:h, :w].reshape(h // 2, 2, w // 2, 2, 6).mean((1, 3))
        whole[..., :5] *= whole[..., 5:]
        found.append(whole)
    return found


class Tile:
    def __init__(self):
        # Colour, slope, cover, all times the cover
        self.at = np.zeros((SIZE, SIZE, 6), dtype=np.float32)

    def over(self, x0, y0, patch, shadow=0.0):
        """Lay a patch over what is there, its corner at (x0, y0) dots. It keeps light from what lies right below."""
        h, w = patch.shape[:2]
        l, t, r, b = max(0, x0), max(0, y0), min(SIZE, x0 + w), min(SIZE, y0 + h)
        if l >= r or t >= b:
            return
        patch = patch[t - y0:b - y0, l - x0:r - x0]
        under = self.at[t:b, l:r]
        cover = patch[..., 5:]
        if shadow:
            soft = np.asarray(Image.fromarray((cover[..., 0] * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(7)), dtype=np.float32)[..., None] / 255
            under[..., :3] *= 1 - shadow * soft
        under *= 1 - cover
        under += patch

    def leaf(self, leaf, x, y, angle, long, squash, light, tint=(1, 1, 1)):
        """With its stalk at (x, y) in a square of side 1, y up, pointing towards `angle` (0 = up, clockwise); `squash` leans it away from the eye"""
        h, w = leaf.shape[:2]
        k = h / (long * SIZE)
        s, c = math.sin(angle), math.cos(angle)
        reach = math.ceil(math.hypot(long * SIZE, long * SIZE * squash * w / h) / 2) + 2
        cx, cy = x * SIZE + s * long * SIZE * 0.5, (1 - y) * SIZE - c * long * SIZE * 0.5
        x0, y0 = round(cx) - reach, round(cy) - reach
        # From the tile back to the scan
        a, b, d, e = c / squash * k, s / squash * k, -s * k, c * k
        ox, oy = x0 - cx, y0 - cy
        way = (a, b, a * ox + b * oy + w / 2, d, e, d * ox + e * oy + h / 2)
        size = (reach * 2, reach * 2)
        patch = np.dstack([np.asarray(Image.fromarray(leaf[..., i]).transform(size, Image.AFFINE, way, Image.BILINEAR)) for i in range(6)]).copy()
        cover = patch[..., 5:]
        ys, xs = np.nonzero(cover[..., 0] > 0.1)
        lean = (1 - squash) * random.choice((-1, 1)) * 0.8
        if len(xs) == 0 or min(x0 + xs.min(), y0 + ys.min()) < RIM or max(x0 + xs.max(), y0 + ys.max()) >= SIZE - RIM:
            return
        patch[..., :3] *= np.array(tint) * light
        u, v = patch[..., 3].copy(), patch[..., 4].copy()
        patch[..., 3] = u * c + v * s + c * lean * cover[..., 0]
        patch[..., 4] = -u * s + v * c - s * lean * cover[..., 0]
        self.over(x0, y0, patch, 0.42)

    def blade(self, points, wide, colour, slope, shadow=0.0, leaf=True):
        """A line that starts as wide as `wide` and ends in a point, through points in a square of side 1. Only wood may be cut off at the rim."""
        p = np.array(points) * SIZE
        if leaf and (p.min() < RIM or p.max() >= SIZE - RIM):
            return
        p[:, 1] = SIZE - p[:, 1]
        way = np.gradient(p, axis=0)
        side = np.stack([-way[:, 1], way[:, 0]], 1) / np.maximum(1e-6, np.hypot(*way.T))[:, None]
        n = len(p)
        half = np.array([wide * SIZE * 0.5 * min(1, 0.5 + i / n * 3) * (1 - (i / (n - 1)) ** 2.2) for i in range(n)])[:, None]
        x0, y0 = np.floor(p.min(0) - wide * SIZE - 12).astype(int)
        x1, y1 = np.ceil(p.max(0) + wide * SIZE + 12).astype(int)
        big = 3
        mask = Image.new('L', ((x1 - x0) * big, (y1 - y0) * big))
        rim = np.concatenate([p + side * half, (p - side * half)[::-1]]) - (x0, y0)
        ImageDraw.Draw(mask).polygon([tuple(q * big) for q in rim], fill=255)
        cover = np.asarray(mask.resize((x1 - x0, y1 - y0), Image.BOX), dtype=np.float32)[..., None] / 255
        self.over(x0, y0, np.dstack([cover * np.array(colour, dtype=np.float32), cover * np.array(slope, dtype=np.float32), cover]), shadow)

    def done(self, tone):
        small = self.at.reshape(TILE, FINE, TILE, FINE, 6).mean((1, 3))
        cover = small[..., 5:].copy()
        # As light on the whole as asked for, however much shade there is within: a tree must not darken as it goes from one way of drawing to the next
        solid = cover[..., 0] > 0.42
        light = ((small[solid][:, :3] / cover[solid] / 255) ** 2.2).mean(0) ** (1 / 2.2) * 255
        small[..., :3] *= np.array(tone) / light
        # What lies between the leaves has their mean colour, so no dark rim shows from afar
        mean = small[..., :3].sum((0, 1)) / cover.sum()
        rgb = small[..., :3] + (1 - cover) * mean
        # Never up to the rim, or the neighbour would show
        cover[:4] = cover[-4:] = 0
        cover[:, :4] = cover[:, -4:] = 0
        print(f'{(cover > 0.42).mean():.0%} covered', end='  ')
        nr = np.dstack([127.5 + 127.5 * np.clip(small[..., 3], -1, 1), cover[..., 0] * 255, 127.5 + 127.5 * np.clip(small[..., 4], -1, 1)])
        return rgb, nr


def about(v, much):
    return v * (1 + (random.random() * 2 - 1) * much)


def tint():
    """Hardly two leaves are of one green, and here and there one turns"""
    if random.random() < 0.02:
        return (1.38, 1.16, 0.78)
    warm = random.random() * 2 - 1
    return (1 + 0.13 * warm, 1 + 0.03 * warm, 1 - 0.16 * warm)


BARK = (92, 76, 56)


def shoot(t, leaves, x, y, angle, long, leaf, light, bend=0.0, step=0.3):
    """A twig with leaves left and right, smaller towards its tip, each turned its own way. @returns points along it"""
    n = max(3, round(long / (leaf * step)))
    points = [(x, y, angle)]
    for i in range(n):
        a = angle + bend * (i + 1) / n + (random.random() - 0.5) * 0.12
        px, py, _ = points[-1]
        points.append((px + math.sin(a) * long / n, py + math.cos(a) * long / n, a))
    t.blade([(px, py) for px, py, _ in points], 0.009 if long > 0.5 else 0.006, [c * light * 0.8 for c in BARK], (0, 0), leaf=False)
    order = list(range(1, n + 1))
    random.shuffle(order)
    for i in order:
        px, py, a = points[i]
        size = about(leaf * (1 - 0.3 * (i / n) ** 2), 0.18)
        side = 1 if i % 2 else -1
        t.leaf(random.choice(leaves), px, py, a + side * about(0.95, 0.35), size, 0.55 + 0.45 * random.random(), light * about(1, 0.16), tint())
        if random.random() < 0.8:
            t.leaf(random.choice(leaves), px, py, a - side * about(0.8, 0.4), size * 0.85, 0.4 + 0.5 * random.random(), light * about(0.8, 0.12), tint())
    px, py, a = points[-1]
    t.leaf(random.choice(leaves), px, py, a + (random.random() - 0.5) * 0.4, leaf * 0.72, 0.8, light * 1.1, tint())
    return points


def spray(t, leaves, x, y, angle, long, leaf, light, sides, reach=0.5, open_=0.85):
    """A branchlet: few side shoots, with air between them that still shows when it is only a few dots high"""
    bend = (random.random() - 0.5) * 0.35
    stem = [(x + math.sin(angle + bend * f / 2) * long * f, y + math.cos(angle + bend * f / 2) * long * f, angle + bend * f, f) for f in (0.14 + 0.62 * i / max(1, sides - 1) for i in range(sides))]
    # Those behind first, in the shade of the others
    for layer in (0, 1):
        for i, (px, py, a, f) in enumerate(stem):
            if (i % 3 == 1) == (layer == 0):
                side = 1 if i % 2 else -1
                shoot(t, leaves, px, py, a + side * about(open_, 0.2), long * reach * (1.02 - 0.75 * f) * about(1, 0.22), leaf, light * (1 if layer else 0.74), -side * 0.3)
    shoot(t, leaves, x, y, angle, long, leaf, light, bend, 0.8)


def broadleaf(kind):
    name, turn, leaf, tone = kind
    leaves = leaves_of(name, turn, tone)
    print(name, len(leaves), 'leaves', end='  ')
    one, many = Tile(), Tile()
    spray(one, leaves, 0.5, 0.004, 0, 0.88, leaf, 1, 6, 0.7, 0.9)
    # A loose one in the corner, for those that are torn off and fly (singleLeaf in trees.ts)
    one.leaf(leaves[0], 0.09, 0.015, 0, 0.14, 1, 1)
    # From the back to the front, each layer lighter; ragged at the rim, with holes to look through
    for layer, (count, light, far) in enumerate(((5, 0.62, 0.02), (9, 0.76, 0.16), (5, 0.88, 0.08), (5, 1, 0.04))):
        for k in range(count):
            a = (k + random.random() * 0.6) / count * math.tau + layer
            out = far * about(1, 0.4) - 0.04
            long = about((0.36, 0.33, 0.28, 0.22)[layer], 0.25)
            spray(many, leaves, 0.5 + math.sin(a) * out, 0.5 + math.cos(a) * out, a + (random.random() - 0.5) * 0.9, long, (leaf * 0.35 + 0.018), light * about(1, 0.1), 4, 0.6)
    return one.done(tone), many.done([c * 0.97 for c in tone])


def brush(t, x, y, angle, long, needle, light):
    """The end of a pine twig: long needles all round it, pointing forwards"""
    n = max(6, int(long / 0.007))
    tip = (x + math.sin(angle) * long, y + math.cos(angle) * long)
    t.blade([(x, y), ((x + tip[0]) / 2, (y + tip[1]) / 2), tip], 0.011, [c * light for c in (104, 78, 52)], (0, 0), leaf=False)
    for layer in (0, 1):
        for i in range(n):
            f = (i + random.random()) / n
            px, py = x + (tip[0] - x) * f, y + (tip[1] - y) * f
            for side in (-1, 1):
                a = angle + side * about(0.82 if layer else 1.1, 0.4) * (1 - 0.5 * f)
                far, sag = needle * about(1 - 0.25 * f, 0.2), about(0.12, 1) * side
                points = [(px + math.sin(a + sag * s) * far * s, py + math.cos(a + sag * s) * far * s) for s in (0, 0.35, 0.7, 1)]
                shade = light * about(1.02 if layer else 0.6, 0.18)
                young = 0.35 * f ** 3
                t.blade(points, 0.0062, [(74 + 26 * young) * shade, (100 + 26 * young) * shade, (52 + 8 * young) * shade], (math.cos(a) * side * 0.5, math.sin(a) * -side * 0.5))


def pine():
    one, many = Tile(), Tile()
    main = [(0.5 + 0.02 * math.sin(f * 5), 0.004 + 0.68 * f) for f in (i / 6 for i in range(7))]
    one.blade(main, 0.02, (96, 72, 50), (0, 0), leaf=False)
    for f, side, long in ((0.16, 1, 0.42), (0.2, -1, 0.44), (0.4, 1, 0.4), (0.5, -1, 0.38), (0.66, 1, 0.3), (0.72, -1, 0.28), (0.86, 1, 0.2), (0.9, -1, 0.2)):
        px, py = main[round(f * 6)]
        a = side * about(0.8, 0.15)
        mid = (px + math.sin(a) * long * 0.5, py + math.cos(a) * long * 0.5)
        one.blade([(px, py), mid, (mid[0] + math.sin(a * 0.7) * 0.05, mid[1] + math.cos(a * 0.7) * 0.05)], 0.013, (90, 68, 48), (0, 0), leaf=False)
        brush(one, *mid, a * 0.8, long * 0.5, 0.17, about(0.92, 0.12))
    brush(one, *main[-1], 0, 0.18, 0.17, 1.05)
    for layer, (count, light, far) in enumerate(((17, 0.62, 0.28), (16, 0.8, 0.22), (17, 1, 0.12))):
        for k in range(count):
            a = (k + random.random() * 0.6) / count * math.tau + layer
            out = far * random.random() ** 0.5 * 1.35
            brush(many, 0.5 + math.sin(a) * out, 0.5 + math.cos(a) * out, a + (random.random() - 0.5), 0.12, 0.12, light * about(1, 0.12))
    return one.done((80, 104, 54)), many.done((78, 101, 52))


def frond():
    """A palm frond from stalk to tip, squeezed into a square: in the game it is three times as long as it is wide"""
    t = Tile()
    for layer in (0, 1):
        for i in range(46):
            for side in (-1, 1):
                f = 0.08 + 0.9 * (i + random.random() * 0.8) / 46
                # Wind has taken some, and leaves others in pairs
                if random.random() < 0.07:
                    continue
                long = 0.475 * math.sin(math.pi * (0.13 + 0.85 * f) ** 0.75) ** 0.6 * about(0.9, 0.12)
                rise = (0.15 + 0.14 * f ** 2) * about(1, 0.5)
                foot = 0.01 + 0.93 * f - 0.07 * f ** 4
                # Those at the tip end within the picture, each at a height of its own
                rise = min(rise, (0.985 - foot) / 0.49 * (0.7 + 0.3 * f * abs(math.sin(i * 2.4 + side))))
                # They leave the rib forwards and hang at the end
                points = [(0.5 + side * long * s, foot + rise * (s - 0.62 * s ** 3)) for s in (0, 0.2, 0.4, 0.6, 0.8, 1)]
                shade = about(1 if layer else 0.6, 0.16) * (0.86 + 0.2 * f)
                dry = max(0, random.random() - 0.82) * 3
                t.blade(points, about(0.0145, 0.2), [(94 + 50 * dry) * shade, (114 + 8 * dry) * shade, (56 - 4 * dry) * shade], (side * about(0.2, 0.8), about(0.35, 0.9) * (1 if layer else -1)), 0.2)
    t.blade([(0.5, 0), (0.5, 0.25), (0.5, 0.5), (0.5, 0.7), (0.5, 0.9)], 0.02, (156, 150, 84), (0, 0), leaf=False)
    return t.done((94, 112, 56))


def gum():
    """Hanging twigs of a gum tree with their long sickle leaves"""
    t = Tile()
    for layer in (0, 1, 2):
        for k in range(5):
            x = 0.5 + ((k + 0.5) / 5 - 0.5) * 0.38 + (random.random() - 0.5) * 0.08
            lean, long = (x - 0.5) * 1.7 + (random.random() - 0.5) * 0.25, about((0.7, 0.74, 0.62)[layer], 0.1)
            light = (0.5, 0.75, 1)[layer]
            foot = 0.01 + random.random() * 0.12
            path = [(0.5 + (x - 0.5) * 0.8 + math.sin(lean * s) * long * s, foot + long * s) for s in (i / 7 for i in range(8))]
            t.blade(path, 0.009, [c * light for c in (150, 104, 74)], (0, 0), leaf=False)
            for i in range(1, 8):
                for side in (-1, 1):
                    if random.random() < 0.18:
                        continue
                    px, py = path[i]
                    a, sag, far = lean + side * about(0.55, 0.6), -side * about(0.5, 0.6), about(0.2, 0.22)
                    points = [(px + math.sin(a + sag * s) * far * s, py + math.cos(a + sag * s) * far * s) for s in (0, 0.17, 0.33, 0.5, 0.67, 0.83, 1)]
                    warm = random.random()
                    t.blade(points, about(0.03, 0.2), [about(72 + 22 * warm, 0.1) * light, about(98 + 8 * warm, 0.1) * light, 50 * light], (about(0.25, 1.5) * side, about(0.2, 1.5)), 0.35)
    return t.done((88, 104, 54))


columns = [broadleaf(k) for k in KINDS] + [pine(), (frond(), gum())]
print()
for size in (1024, 512):
    for i, (name, quality, chroma) in enumerate((('leaves', 50, '4:2:0'), ('leaves.nr', 34, '4:4:4'))):
        whole = np.hstack([np.vstack([part[i] for part in c]) for c in columns])
        picture = Image.fromarray(np.clip(whole, 0, 255).astype(np.uint8)).resize((size * 5 // 2, size), Image.LANCZOS)
        file = TO / str(size) / f'{name}.avif'
        picture.save(file, quality=quality, subsampling=chroma, speed=4)
        print(file.name, size, file.stat().st_size)
