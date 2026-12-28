"""Draws sprays of Norway spruce, needle by needle, and packs them into one picture.
Usage: python3 scripts/needles.py   (needs numpy and Pillow 11.3 or later)
  needles.avif     colour: a single spray above, a dense bough below, both growing upwards
  needles.nr.avif  red, blue: slope of the surface; green: where there is a needle
"""
import math
import random
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

random.seed(5)
TILE, FINE = 512, 4
SIZE = TILE * FINE
TO = Path(__file__).parent.parent / 'public' / 'textures'


class Tile:
    def __init__(self):
        self.pictures = [Image.new(mode, (SIZE, SIZE), fill) for mode, fill in (('RGB', 0), ('RGB', (128, 128, 128)), ('L', 0))]
        self.pens = [ImageDraw.Draw(p) for p in self.pictures]

    def line(self, x0, y0, x1, y1, wide, colour, slope):
        """In a square of side 1, y pointing up"""
        at = [x0 * SIZE, (1 - y0) * SIZE, x1 * SIZE, (1 - y1) * SIZE]
        w = max(1, round(wide * SIZE))
        tilt = (round(127.5 + 127.5 * slope[0]), 0, round(127.5 + 127.5 * slope[1]))
        for pen, ink in zip(self.pens, (tuple(int(max(0, min(255, c))) for c in colour), tilt, 255)):
            pen.line(at, fill=ink, width=w)

    def done(self):
        rgb, slope, cover = (np.asarray(p.resize((TILE, TILE), Image.BOX), dtype=np.float32) for p in self.pictures)
        a = cover[..., None] / 255
        a[:4] = a[-4:] = 0
        a[:, :4] = a[:, -4:] = 0
        # What lies between the needles has their mean colour, so no dark rim shows from afar
        mean = rgb.sum((0, 1)) / np.maximum(1e-3, cover.sum() / 255)
        colour = rgb + (1 - cover[..., None] / 255) * mean
        nr = np.dstack([slope[..., 0], a[..., 0] * 255, slope[..., 2]])
        print(f'{a.mean():.0%} covered')
        return colour, nr


def shoot(t, x, y, angle, long, light, needle=0.034, bend=0.0):
    """A twig with needles all round it. The young tip is paler. @returns points along it"""
    n = max(4, int(long / 0.0052))
    points = []
    for i in range(n):
        f = i / n
        a = angle + bend * f
        points.append((x, y, a))
        x1, y1 = x + math.sin(a) * long / n, y + math.cos(a) * long / n
        t.line(x, y, x1, y1, 0.0058 * (1 - 0.55 * f), [c * light for c in (104, 76, 50)], (0, 0))
        x, y = x1, y1
    for layer in range(2):
        for i, (px, py, a) in enumerate(points):
            f = i / n
            for side in (-1, 1):
                for _ in range(1 if layer else 2):
                    lean = side * (0.62 + random.random() * 0.5) * (1 - 0.35 * f)
                    reach = needle * (0.75 + random.random() * 0.4) * (1 - 0.35 * f ** 4) * (1 if layer else 1.05)
                    if layer:
                        lean *= 0.62  # those on top point more along the twig
                    b = a + lean
                    shade = light * ((0.9 + 0.32 * random.random()) if layer else (0.56 + 0.2 * random.random())) * (1 + 0.3 * f ** 3)
                    young = f ** 4 * 0.8
                    colour = [(62 + 26 * young) * shade, (92 + 26 * young) * shade, (57 - 4 * young) * shade]
                    slope = (math.cos(b) * side * 0.5 + (random.random() - 0.5) * 0.5, -math.sin(b) * side * 0.5 + (random.random() - 0.5) * 0.4)
                    t.line(px, py, px + math.sin(b) * reach, py + math.cos(b) * reach, 0.0031, colour, slope)
    return points


def spray(t, x, y, angle, long, light, needle=0.034, pairs=9):
    """A twig with side shoots in one plane, shorter towards its tip, as spruces grow them"""
    stem = [(x + math.sin(angle) * long * f, y + math.cos(angle) * long * f) for f in (0.08 + 0.8 * i / pairs for i in range(pairs))]
    for i, (sx, sy) in enumerate(stem):
        f = i / pairs
        for side in (-1, 1):
            reach = long * (0.5 * math.sin(math.pi * min(1, 0.24 + f * 0.8)) + 0.05) * (0.8 + random.random() * 0.35)
            a = angle + side * (0.95 - 0.25 * f + (random.random() - 0.5) * 0.24)
            main = shoot(t, sx, sy, a, reach, light * (0.86 + random.random() * 0.2), needle, -side * 0.25)
            if reach > 0.16:
                for k, way in ((0.38, 1), (0.6, -1)):
                    px, py, pa = main[int(len(main) * k)]
                    shoot(t, px, py, pa + way * 0.75, reach * 0.36, light * (0.86 + random.random() * 0.24), needle * 0.92)
    shoot(t, x, y, angle, long, light * 1.04, needle)


one = Tile()
spray(one, 0.5, 0.005, 0, 0.95, 1)

many = Tile()
for layer, (count, light) in enumerate(((13, 0.55), (13, 0.76), (10, 1))):
    for k in range(count):
        side = (k + 0.5) / count * 2 - 1 + (random.random() - 0.5) * 0.12
        foot = random.random() * (0.3, 0.42, 0.5)[layer]
        long = (0.62, 0.52, 0.44)[layer] * (1 - 0.35 * abs(side)) * (0.85 + random.random() * 0.25)
        spray(many, 0.5 + side * 0.2, 0.02 + foot, side * 0.62 + (random.random() - 0.5) * 0.3, long, light * (0.9 + random.random() * 0.2), 0.024, 6)

parts = [t.done() for t in (one, many)]
for size in (1024, 512):
    for i, (name, quality, chroma) in enumerate((('needles', 62, '4:2:0'), ('needles.nr', 50, '4:4:4'))):
        whole = np.vstack([p[i] for p in parts])
        picture = Image.fromarray(np.clip(whole, 0, 255).astype(np.uint8)).resize((size // 2, size), Image.LANCZOS)
        file = TO / str(size) / f'{name}.avif'
        picture.save(file, quality=quality, subsampling=chroma, speed=4)
        print(file.name, size, file.stat().st_size)
