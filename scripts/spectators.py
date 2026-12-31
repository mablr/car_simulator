"""Models the people in the stands out of rounded solids and draws each from the front and from the side, for the cards
of src/world/spectators.ts.
Usage: python3 scripts/spectators.py [preview.png]   (needs numpy and Pillow 11.3 or later)
  people.avif     how much of a dot is cloth (red), trousers, shirt or hair by height (green) and skin (blue): together, how much of it is covered
  people.nr.avif  red, green: slope of the surface; blue: how much light gets there
"""
import math
import sys
from multiprocessing import Pool
from pathlib import Path

import numpy as np
from PIL import Image

SIZE, ACROSS, FINE = 1024, 10, 3
# Cards in the picture: 1.024 m wide, 1.5 m high for whoever sits and 2.12 m for whoever stands, a hundred dots to the metre
WIDE, SEATED, UPRIGHT = 102.4, 150, 212
VIEWS = (0.0, 0.9)
TO = Path(__file__).parent.parent / 'public' / 'textures'
CLOTH, OTHER, SKIN = 0, 1, 2

v = lambda *p: np.array(p, dtype=np.float32)


# Solids: each gives the distance to its surface
def limb(a, b, r0, r1=None, flat=1.0):
    a, b, r1 = v(*a), v(*b), r0 if r1 is None else r1
    if flat != 1.0:
        a, b = a / v(1, 1, flat), b / v(1, 1, flat)
    ab = b - a
    n = max(float(ab @ ab), 1e-9)

    def d(p):
        q = p / v(1, 1, flat) if flat != 1.0 else p
        h = np.clip(((q - a) @ ab) / n, 0, 1)
        return (np.linalg.norm(q - a - h[:, None] * ab, axis=1) - (r0 + (r1 - r0) * h)) * min(flat, 1.0)
    return d


def ball(c, r):
    c, r = v(*c), v(*r)

    def d(p):
        q = (p - c) / r
        k = np.linalg.norm(q, axis=1)
        return k * (k - 1) / np.maximum(np.linalg.norm(q / r, axis=1), 1e-6)
    return d


def box(c, h, r=0.004, turn=0.0):
    c, h = v(*c), v(*h)
    s, k = math.sin(turn), math.cos(turn)

    def d(p):
        q = p - c
        if turn:
            q = np.stack([q[:, 0] * k - q[:, 2] * s, q[:, 1], q[:, 0] * s + q[:, 2] * k], 1)
        q = np.abs(q) - h + r
        return np.linalg.norm(np.maximum(q, 0), axis=1) + np.minimum(q.max(1), 0) - r
    return d


def cut(d, at, way):
    """What is left of a solid on the far side of a plane"""
    at, way = v(*at), v(*way)
    way = way / np.linalg.norm(way)
    return lambda p: np.maximum(d(p), (p - at) @ way)


def shell(c, r, low, scallop=0.0):
    c = v(*c)

    def d(p):
        q = p - c
        turn = np.arctan2(q[:, 2], q[:, 0])
        return np.maximum(np.abs(np.linalg.norm(q, axis=1) - r + scallop * np.abs(np.sin(turn * 4))) - 0.008, low - p[:, 1]) * 0.8
    return d


def folds(seed, amount, hang=0.0):
    """Creases: a few warped waves, never the same on two people"""
    r = np.random.default_rng(seed)
    waves = [(r.normal(size=3) * v(1, 0.8 * (1 - hang), 1), r.uniform(0, 6.3), f, a) for f, a in ((22, 1), (31, 0.8), (47, 0.5), (70, 0.3), (90, 0.2))]
    waves = [((k / np.linalg.norm(k) * f).astype(np.float32), p, a) for k, p, f, a in waves]

    def h(p):
        bent = p + 0.035 * np.sin(p[:, [1, 2, 0]] * 17 + seed)
        return amount * sum(a * (1 - 2 * np.abs(np.sin(bent @ k * 0.5 + f))) for k, f, a in waves)
    return h


class Part:
    def __init__(self, kind, solids, blend=0.0, tone=1.0, crease=None, paint=None):
        self.kind, self.solids, self.blend, self.tone, self.crease, self.paint = kind, solids, blend, tone, crease, paint

    def __call__(self, p):
        out = self.solids[0](p)
        for s in self.solids[1:]:
            d = s(p)
            if self.blend:
                h = np.maximum(self.blend - np.abs(out - d), 0) / self.blend
                out = np.minimum(out, d) - h * h * self.blend * 0.25
            else:
                out = np.minimum(out, d)
        return out + self.crease(p) if self.crease else out


def person(seed, sits=True, arms='lap', head='short', wears='jacket', build=1.0, tall=1.0, lean=0.0, look=0.0, extra=None, woman=False):
    """Somebody whose seat, or feet, are at the origin and who looks along +z"""
    parts = []
    r = np.random.default_rng(seed)
    hip = 0.53 if sits else 0.95
    b = build
    broad = (0.172 if woman else 0.192) * (0.6 + 0.4 * b)
    neck = hip + 0.54
    fwd = lambda y: lean * max(0.0, y - hip)  # how far the back leans forward at this height
    at = lambda x, y, z=0.0: (x, y, z + fwd(y))
    crease = folds(seed, 0.0042)
    # Trunk
    low = hip + (0.02 if sits else 0.03)
    trunk = [
        limb(at(0, low, 0.0), at(0, hip + 0.2), 0.158 * b, 0.148 * b, 0.66), limb(at(0, hip + 0.2), at(0, hip + 0.38, 0.01), 0.15 * b, 0.172 * b, 0.66),
        limb(at(-broad + 0.05, hip + 0.47), at(broad - 0.05, hip + 0.47), 0.062 * b), limb(at(0, hip + 0.45, -0.01), at(0, hip + 0.545, 0), 0.075, 0.056),
    ]
    if woman:
        trunk += [ball(at(s * 0.065, hip + 0.33, 0.085), (0.062, 0.062, 0.05)) for s in (-1, 1)]
    shoulder = {s: at(s * broad, hip + 0.465) for s in (-1, 1)}
    reach = {
        'lap': (((-0.255, hip + 0.19, 0.06), (-0.05, hip + 0.1, 0.27)), ((0.255, hip + 0.19, 0.06), (0.06, hip + 0.1, 0.25))),
        'knees': (((-0.26, hip + 0.18, 0.1), (-0.13, hip + 0.09, 0.36)), ((0.25, hip + 0.18, 0.1), (0.14, hip + 0.09, 0.34))),
        'folded': (((-0.25, hip + 0.2, 0.09), (0.09, hip + 0.25, 0.2)), ((0.25, hip + 0.2, 0.09), (-0.09, hip + 0.22, 0.21))),
        'phone': (((-0.24, hip + 0.27, 0.2), (-0.055, hip + 0.56, 0.32)), ((0.24, hip + 0.27, 0.2), (0.055, hip + 0.56, 0.32))),
        'chin': (((-0.2, hip + 0.19, 0.2), (-0.03, hip + 0.5, 0.17)), ((0.24, hip + 0.19, 0.08), (-0.02, hip + 0.13, 0.24))),
        'point': (((-0.36, hip + 0.6, 0.12), (-0.38, hip + 0.86, 0.17)), ((0.255, hip + 0.19, 0.06), (0.1, hip + 0.1, 0.27))),
        'up': (((-0.33, hip + 0.66, 0.05), (-0.31, hip + 0.94, 0.08)), ((0.32, hip + 0.67, 0.05), (0.27, hip + 0.95, 0.1))),
        'wide': (((-0.38, hip + 0.55, 0.05), (-0.42, hip + 0.82, 0.08)), ((0.37, hip + 0.57, 0.03), (0.43, hip + 0.83, 0.1))),
        'clap': (((-0.25, hip + 0.24, 0.13), (-0.035, hip + 0.38, 0.29)), ((0.25, hip + 0.24, 0.13), (0.035, hip + 0.37, 0.29))),
        'drink': (((-0.23, hip + 0.27, 0.17), (-0.04, hip + 0.5, 0.2)), ((0.255, hip + 0.19, 0.06), (0.09, hip + 0.1, 0.27))),
        'down': (((-0.245, hip + 0.18, -0.02), (-0.235, hip - 0.07, 0.07)), ((0.25, hip + 0.18, -0.03), (0.23, hip - 0.07, 0.05))),
        'hips': (((-0.36, hip + 0.22, -0.06), (-0.18, hip + 0.06, 0.05)), ((0.245, hip + 0.18, -0.02), (0.22, hip - 0.07, 0.08))),
        'hold': (((-0.23, hip + 0.24, 0.1), (-0.1, hip + 0.36, 0.23)), ((0.255, hip + 0.19, 0.06), (0.06, hip + 0.1, 0.25))),
        'flag': (((-0.31, hip + 0.55, 0.08), (-0.27, hip + 0.8, 0.12)), ((0.25, hip + 0.18, -0.03), (0.23, hip - 0.07, 0.05))),
    }[arms]
    sleeves, bare, hands = [], [], []
    short = wears in ('shirt', 'vest')
    for s, (elbow, wrist) in zip((-1, 1), reach):
        elbow, wrist = v(*at(*elbow)), v(*at(*wrist))
        if sits and wrist[1] > hip + 0.7:
            # There is no more room on the card
            wrist = elbow + (wrist - elbow) * 0.6 + v(0, 0, 0.08)
        way = (wrist - elbow) / np.linalg.norm(wrist - elbow)
        thick = 0.054 * (0.5 + 0.5 * b) * (0.86 if woman else 1)
        if short:
            top = v(*shoulder[s])
            half = top + (elbow - top) * 0.55
            sleeves.append(limb(top, half, thick * 1.05, thick * 1.12))
            bare += [limb(half, elbow, thick * 0.78, thick * 0.7), limb(elbow, wrist, thick * 0.72, thick * 0.48)]
        else:
            sleeves += [limb(shoulder[s], elbow, thick * 1.08, thick * 0.95), limb(elbow, wrist, thick * 0.97, thick * 0.72)]
        hands += [limb(wrist, wrist + way * 0.075, 0.033, 0.034), limb(wrist + way * 0.06, wrist + way * 0.135, 0.028, 0.017)]
    if wears == 'cape':
        # A sheet with a hood, wide at the hem
        hem = 0.56 if sits else 0.62
        cape = [limb(at(0, hem, 0.02), at(0, hip + 0.42, 0.0), 0.2 if sits else 0.27, 0.16, 0.72), limb(at(-broad + 0.03, hip + 0.47), at(broad - 0.03, hip + 0.47), 0.085)]
        for s, (elbow, wrist) in zip((-1, 1), reach):
            cape.append(limb(shoulder[s], at(*elbow), 0.075, 0.075))
            cape.append(limb(at(*elbow), at(*wrist), 0.075, 0.06))
            if sits:
                cape += [limb((s * 0.08, 0.55, 0.05), (s * 0.14, 0.53, 0.42), 0.12, 0.1), limb((s * 0.14, 0.52, 0.44), (s * 0.15, 0.34, 0.46), 0.1, 0.11)]
        if not sits:
            # It ends in a hem, and does not close below like a bag
            cape = [cut(d, (0, hem - 0.06, 0), (0, -1, 0.12)) for d in cape]
        parts.append(Part(CLOTH, cape, 0.07, 1.0, folds(seed, 0.0055 if sits else 0.0075, 0.85)))
    else:
        chest = hip + 0.36

        def paint(p):
            x, y, ahead = np.abs(p[:, 0]), p[:, 1], p[:, 2] > fwd(chest) - 0.02
            # A shirt under it, letters across the chest, a band around it, sleeves of another colour, braces of a rucksack, a scarf
            return {
                'open': ahead & (x < 0.012 + 0.1 * (y - hip)) & (y > hip + 0.1), 'print': ahead & (x < 0.085) & (np.abs(y - chest) < 0.036) & (np.sin(p[:, 0] * 190) > -0.55),
                'band': (np.abs(y - chest + 0.05) < 0.045), 'raglan': (x > broad - 0.02 + (hip + 0.47 - y) * 0.12) & (y > hip + 0.22),
                'vest': ahead & (np.abs(x - 0.1) < 0.022) & (y > hip + 0.2), 'scarf': (y > hip + 0.49) | (ahead & (np.abs(p[:, 0] - 0.05) < 0.034) & (y > hip + 0.2)),
            }.get(wears, np.zeros(len(p), bool))
        parts.append(Part(CLOTH, trunk + sleeves, 0.035, 1.0, crease, paint))
    if bare:
        parts.append(Part(SKIN, bare, 0.02))
    parts.append(Part(SKIN, hands, 0.012, 0.95))
    # Legs
    if sits:
        spread = 0.1 if woman else 0.14 + 0.04 * r.random()
        legs = []
        for s in (-1, 1):
            knee, foot = (s * spread, 0.51, 0.43), (s * (spread + 0.02 * r.normal()), 0.1, 0.4 + 0.05 * r.random())
            legs += [limb((s * 0.09, hip - 0.01, 0.02), knee, 0.09 * b, 0.068), limb(knee, foot, 0.066, 0.05)]
            parts.append(Part(OTHER, [limb((foot[0], 0.045, foot[2] - 0.03), (foot[0] * 1.15, 0.035, foot[2] + 0.13), 0.045, 0.036)], 0, 0.45 if r.random() < 0.6 else 1.6))
    else:
        legs = []
        for s in (-1, 1):
            knee, foot = (s * 0.1, 0.5, 0.03), (s * 0.115, 0.1, -0.02)
            legs += [limb((s * 0.085, hip - 0.04, 0), knee, 0.092 * b, 0.066), limb(knee, foot, 0.064, 0.05)]
            parts.append(Part(OTHER, [limb((foot[0], 0.045, -0.04), (foot[0] * 1.2, 0.035, 0.13), 0.045, 0.036)], 0, 0.45))
        legs.append(limb((-0.06, hip + 0.0, 0), (0.06, hip + 0.0, 0), 0.118 * b, None, 0.95))
    parts.append(Part(OTHER, legs, 0.03, 1.0, folds(seed + 9, 0.004)))
    # Head, turned a little towards whatever goes on
    hy = hip + 0.675
    o = v(*at(0, hy, 0.012))
    parts.append(Part(SKIN, [limb(at(0, neck - 0.05, -0.005), at(0, neck + 0.06, 0.005), 0.052)]))
    t = lambda x, y, z: (o[0] + x * math.cos(look) + z * math.sin(look), o[1] + y, o[2] - x * math.sin(look) + z * math.cos(look))
    way = lambda x, y, z: (x * math.cos(look) + z * math.sin(look), y, -x * math.sin(look) + z * math.cos(look))
    parts.append(Part(SKIN, [ball(t(0, 0.012, -0.004), (0.074, 0.096, 0.09)), ball(t(0, -0.055, 0.026), (0.052, 0.058, 0.056)), limb(t(0, 0.018, 0.084), t(0, -0.018, 0.098), 0.008, 0.013)], 0.022))
    parts.append(Part(SKIN, [ball(t(s * 0.076, -0.004, 0.0), (0.012, 0.028, 0.018)) for s in (-1, 1)], 0, 0.85))
    eyes = [ball(t(s * 0.03, 0.013, 0.08), (0.02, 0.0105, 0.012)) for s in (-1, 1)]
    if r.random() < 0.34:
        parts.append(Part(OTHER, [box(t(0, 0.013, 0.076), (0.066, 0.017, 0.022), 0.012, look)], 0, 0.12))
    else:
        parts.append(Part(SKIN, eyes, 0, 0.28))
    parts.append(Part(SKIN, [ball(t(0, -0.053, 0.075), (0.024, 0.0065, 0.014))], 0, 0.5))
    c = lambda k, up=0.0: ball(t(0, 0.02 + up, -0.01), (0.074 + k, 0.093 + k, 0.09 + k))
    lock = folds(seed + 5, 0.006)
    if head in ('short', 'long', 'bun', 'tail', 'beard'):
        # Hair ends at the forehead and in front of the ears
        parts.append(Part(OTHER, [cut(cut(c(0.013), t(0, 0.05, 0.055), way(0, -0.75, 0.66)), t(0, -0.06, 0), way(0, -1, 0))], 0, 1.0, lock))
    if head == 'long':
        parts.append(Part(OTHER, [limb(t(s * 0.066, 0.02, -0.02), t(s * 0.08, -0.15, 0.0), 0.03, 0.026) for s in (-1, 1)] + [limb(t(0, 0, -0.07), t(0, -0.17, -0.06), 0.07, 0.05)], 0.03, 0.92, lock))
    if head == 'bun':
        parts.append(Part(OTHER, [ball(t(0, 0.115, -0.05), (0.042, 0.038, 0.042))], 0, 1.0, lock))
    if head == 'tail':
        parts.append(Part(OTHER, [limb(t(0, 0.02, -0.1), t(0.05, -0.17, -0.1), 0.034, 0.02)], 0, 1.0, lock))
    if head == 'beard':
        parts.append(Part(OTHER, [cut(ball(t(0, -0.058, 0.022), (0.061, 0.066, 0.063)), t(0, -0.034, 0), way(0, 1, 0.25))], 0, 0.9, lock))
    if head in ('cap', 'capback', 'longcap'):
        parts.append(Part(OTHER, [cut(c(0.017), t(0, 0.035, 0), way(0, -1, 0))], 0, 1.0))
        z = 1 if head != 'capback' else -1
        parts.append(Part(OTHER, [cut(ball(t(0, 0.035, z * 0.105), (0.068, 0.026, 0.085)), t(0, 0.04, 0), way(0, -1, 0))], 0, 0.8))
        if head == 'longcap':
            parts.append(Part(OTHER, [limb(t(s * 0.068, 0.0, -0.03), t(s * 0.08, -0.15, 0.0), 0.024, 0.024) for s in (-1, 1)], 0, 0.5, lock))
        else:
            parts.append(Part(OTHER, [cut(c(0.008), t(0, 0.04, -0.02), way(0, 0.3, 1))], 0, 0.45))
    if head == 'beanie':
        parts.append(Part(OTHER, [cut(c(0.022, 0.012), t(0, 0.045, 0.02), way(0, -1, 0.15)), ball(t(0, 0.145, -0.01), (0.026, 0.026, 0.026))], 0, 1.0))
    if head == 'brim':
        parts.append(Part(OTHER, [cut(c(0.019, 0.004), t(0, 0.045, 0), way(0, -1, 0)), ball(t(0, 0.048, 0.0), (0.16, 0.011, 0.17))], 0.02, 1.0))
    if head == 'hood':
        parts.append(Part(CLOTH, [cut(c(0.03, -0.005), t(0, 0.0, 0.058), way(0, -0.25, 1)), limb(t(0, -0.09, -0.03), t(0, -0.13, -0.02), 0.085, 0.1)], 0.03, 1.0, crease))
    if arms == 'phone':
        parts.append(Part(OTHER, [box(at(0, hip + 0.66, 0.36), (0.075, 0.038, 0.006))], 0, 0.15))
    if arms == 'drink':
        parts.append(Part(SKIN, [limb(at(-0.015, hip + 0.55, 0.22), at(-0.005, hip + 0.64, 0.18), 0.03)], 0, 1.7))
    if extra == 'umbrella':
        parts.append(Part(OTHER, [limb(at(-0.1, hip + 0.4, 0.26), at(-0.04, hip + 1.1, 0.12), 0.008)], 0, 0.3))
        parts.append(Part(CLOTH, [shell((-0.03, hip + 0.52, 0.1), 0.62, hip + 0.86, 0.02)], 0, 1.0))
    if extra == 'flag':
        parts.append(Part(OTHER, [limb((-0.28, 1.62, 0.12), (-0.24, 2.1, 0.14), 0.009)], 0, 0.8))
        cloth = box((0.02, 1.96, 0), (0.24, 0.125, 0.006), 0.003)

        def flies(p):
            q = p.copy()
            far = np.clip(p[:, 0] + 0.24, 0, 0.6)
            q[:, 2] -= 0.13 + far * 0.24 * np.sin(p[:, 0] * 17 + 1 + p[:, 1] * 4)
            q[:, 1] += far * 0.1 * np.sin(p[:, 0] * 11)
            return cloth(q) * 0.6
        parts.append(Part(CLOTH, [flies]))
    return parts, tall


S = lambda seed, **k: dict(seed=seed, **k)
# Twenty who sit; the last three are wrapped up against the rain
SIT = [
    S(1, arms='lap', head='short', wears='print'), S(2, arms='folded', head='cap', wears='band', build=1.12, lean=-0.05), S(3, arms='lap', head='long', wears='open', woman=True, build=0.88, look=0.35),
    S(4, arms='knees', head='beard', wears='shirt', lean=0.35, build=1.05), S(5, arms='phone', head='tail', wears='jacket', woman=True, build=0.86), S(6, arms='chin', head='cap', wears='shirt', lean=0.3, look=-0.25),
    S(7, arms='clap', head='brim', wears='jacket', build=1.16), S(8, arms='drink', head='capback', wears='shirt', build=1.0, look=0.2), S(9, arms='knees', head='longcap', wears='raglan', woman=True, build=0.85, lean=0.15),
    S(10, arms='point', head='short', wears='open', look=0.4), S(11, arms='folded', head='beanie', wears='scarf', lean=0.02), S(12, arms='lap', head='cap', wears='raglan', build=0.72, tall=0.8, look=-0.3),
    S(13, arms='up', head='cap', wears='print'), S(14, arms='lap', head='bun', wears='vest', woman=True, build=0.9, look=-0.4), S(15, arms='phone', head='cap', wears='print', build=1.1),
    S(16, arms='knees', head='short', wears='jacket', lean=0.42, build=1.0, look=0.3), S(17, arms='lap', head='beard', wears='vest', build=1.2, lean=-0.08),
    S(18, arms='lap', head='hood', wears='cape'), S(19, arms='folded', head='hood', wears='cape', build=1.1, look=0.3), S(20, arms='knees', head='hood', wears='cape', lean=0.25, look=-0.3),
]
# Ten in the tall cards: seven on their feet, one of them in a cape, and two who sit under an umbrella
STAND = [
    S(31, sits=False, arms='up', head='cap', wears='print'), S(32, sits=False, arms='wide', head='short', wears='band', build=1.05), S(33, sits=False, arms='point', head='long', wears='open', woman=True, build=0.86),
    S(34, sits=False, arms='phone', head='cap', wears='print', build=1.08), S(35, sits=False, arms='clap', head='tail', wears='print', woman=True, build=0.88), S(36, sits=False, arms='flag', head='cap', wears='print', extra='flag'),
    S(37, sits=False, arms='hips', head='brim', wears='jacket', build=1.14), S(38, sits=False, arms='down', head='hood', wears='cape'),
    S(39, arms='hold', head='short', wears='jacket', extra='umbrella'), S(40, arms='hold', head='long', wears='open', woman=True, extra='umbrella', build=0.9),
]


def around(clear):
    """Whoever sits next to, before and behind them, and the bench: all they keep the light off"""
    solids = [box((0, 0.22, -0.02 - clear), (3, 0.22, 0.2)), box((0, -0.05, 0.3), (3, 0.05, 0.9)), box((0, 0.22, -0.9), (3, 0.24, 0.46))]
    for x, y, z in [(-0.56, 0, 0), (0.56, 0, 0), *[(k * 0.56 + 0.2, s * 0.52, s * -0.88) for k in (-1, 0, 1) for s in (-1, 1)]]:
        solids += [limb((x, y + 0.5, z), (x, y + 1.0, z), 0.17, 0.17), ball((x, y + 1.2, z), (0.09, 0.12, 0.1)), limb((x, y + 0.5, z + 0.05), (x, y + 0.5, z + 0.42), 0.16, 0.13)]
    return Part(CLOTH, solids)


def draw(job):
    who, high, turn = job
    parts, tall = person(**who)
    w, h = round(WIDE), high
    xs, ys = (np.arange(w * FINE) + 0.5) / FINE / 100 - WIDE / 200, high / 100 - (np.arange(h * FINE) + 0.5) / FINE / 100
    X, Y = (a.ravel().astype(np.float32) / tall for a in np.meshgrid(xs, ys))
    right, to = v(math.cos(turn), 0, -math.sin(turn)), v(math.sin(turn), 0, math.cos(turn))
    # The bench is what they sit on: seen from the side, too, it stays in the middle
    base = v(0, 0, 0.17) if who.get('sits', True) else v(0, 0, 0)
    p = base + X[:, None] * right + Y[:, None] * v(0, 1, 0) + 1.2 * to
    n = len(p)
    whole = lambda q: np.min([part(q) for part in parts], axis=0)
    hit, live = np.zeros(n, bool), np.arange(n)
    gone = np.zeros(n, np.float32)
    for _ in range(90):
        d = whole(p[live])
        got = d < 0.0012
        hit[live[got]] = True
        live, d = live[~got], d[~got]
        p[live] -= to * (d * 0.75)[:, None]
        gone[live] += d * 0.75
        live = live[gone[live] < 2.4]
        if not len(live):
            break
    at = p[hit]
    each = np.stack([part(at) for part in parts])
    which = each.argmin(0)
    painted = np.stack([part.paint(at) if part.paint else np.zeros(len(at), bool) for part in parts])[which, np.arange(len(at))]
    kind, tone = np.array([part.kind for part in parts])[which], np.array([part.tone for part in parts], np.float32)[which]
    kind = np.where(painted, OTHER, kind)
    e = 0.0045
    normal = np.stack([whole(at + e * a) - whole(at - e * a) for a in np.eye(3, dtype=np.float32)], 1)
    normal /= np.maximum(np.linalg.norm(normal, axis=1, keepdims=True), 1e-9)
    # How much of the sky, and of what lies around, each spot sees
    others = around(0 if who.get('sits', True) else 0.4)
    rng = np.random.default_rng(who['seed'])
    light, total = np.zeros(len(at), np.float32), 0
    for _ in range(14):
        way = rng.normal(size=(len(at), 3)).astype(np.float32)
        way = normal + way / np.linalg.norm(way, axis=1, keepdims=True) * 0.98 + v(0, 0.35, 0)
        way /= np.linalg.norm(way, axis=1, keepdims=True)
        free = np.ones(len(at), np.float32)
        for t in (0.025, 0.06, 0.13, 0.26, 0.5, 0.85):
            q = at + normal * 0.006 + way * t
            free = np.minimum(free, np.clip(np.minimum(whole(q), others(q)) / (t * 0.5) + 0.12, 0, 1))
        light += free
        total += 1
    shade = np.clip((light / total) ** 0.85 * tone * 0.8, 0, 1)
    side = normal @ right
    out = np.zeros((n, 7), np.float32)
    out[hit] = np.stack([*(kind == k for k in range(3)), side, normal[:, 1], shade, np.ones(len(at))], 1)
    out = out.reshape(h, FINE, w, FINE, 7).mean((1, 3))
    # No picture reaches the edge of its card
    out[:2] = out[-1:] = out[:, :2] = out[:, -2:] = 0
    return out


def spread(values, cover):
    """Around each person their own shade goes on, so that no rim shows from afar"""
    levels = [(values * cover[..., None], cover)]
    while levels[-1][1].shape[0] > 1:
        a, c = levels[-1]
        k = a.shape[0] // 2
        levels.append((a.reshape(k, 2, k, 2, -1).mean((1, 3)), c.reshape(k, 2, k, 2).mean((1, 3))))
    out = levels[-1][0] / np.maximum(levels[-1][1], 1e-6)[..., None]
    for a, c in levels[-2::-1]:
        out = out.repeat(2, 0).repeat(2, 1)
        m = np.clip(c * 4, 0, 1)[..., None]
        out = a / np.maximum(c, 1e-6)[..., None] * m + out * (1 - m)
    return out


def main():
    jobs = [(who, high, turn) for people, high in ((SIT, SEATED), (STAND, UPRIGHT)) for turn in VIEWS for who in people]
    with Pool(4) as pool:
        cells = pool.map(draw, jobs, 1)
    sheet = np.zeros((SIZE, SIZE, 7), np.float32)
    col, top, last = 0, 0, SEATED
    reach = []
    for cell, (who, high, _) in zip(cells, jobs):
        if col == ACROSS:
            col, top = 0, top + last
        last = high
        x = round(col * WIDE)
        sheet[top:top + high, x:x + cell.shape[1]] = cell
        ys, xs = np.nonzero(cell[..., 6] > 0.02)
        reach.append([xs.min(), xs.max() + 1, high - ys.min()])
        col += 1
    cover = sheet[..., 6]
    # What is left is rounded so that the three still add up to what is covered
    slopes = np.concatenate([sheet[..., 3:5] / np.maximum(cover, 1e-6)[..., None] * 0.5 + 0.5, sheet[..., 5:6] / np.maximum(cover, 1e-6)[..., None]], -1)
    slopes = spread(slopes, cover)
    kinds = Image.fromarray(np.rint(sheet[..., :3] * 255).astype(np.uint8))
    relief = Image.fromarray(np.rint(np.clip(slopes, 0, 1) * 255).astype(np.uint8))
    for size in (1024, 512):
        fit = lambda im: im if size == SIZE else im.resize((size, size), Image.BOX)
        fit(kinds).save(TO / str(size) / 'people.avif', quality=96, subsampling='4:4:4', speed=2)
        fit(relief).save(TO / str(size) / 'people.nr.avif', quality=82, subsampling='4:4:4', speed=2)
    print('furthest left, right and up, dots:')
    for at in range(0, len(reach), ACROSS):
        print('  ' + ', '.join(f'[{a}, {b}, {c}]' for a, b, c in reach[at:at + ACROSS]))
    if len(sys.argv) > 1:
        look(sheet, slopes, sys.argv[1])


def look(sheet, slopes, to):
    """The people in some clothes, to judge them by"""
    r = np.random.default_rng(3)
    out = np.full((SIZE, SIZE, 3), 0.16)
    tops = [0, 150, 300, 450, 600, 812, 1024]
    for row in range(6):
        for col in range(10):
            a, b, x0, x1 = tops[row], tops[row + 1], round(col * WIDE), round((col + 1) * WIDE)
            s, n = sheet[a:b, x0:x1], slopes[a:b, x0:x1]
            cloth, hair, legs, second = r.choice([0.02, 0.05, 0.3, 0.6], 1) * r.uniform(0.4, 1, 3), v(0.05, 0.03, 0.02), v(0.03, 0.05, 0.1), v(0.6, 0.6, 0.6)
            y = np.arange(b - a, 0, -1)[:, None, None] / 100
            tall = row > 3 and not col > 7
            other = np.where(y > (1.42 if tall else 1.0), hair, np.where(y > (1.0 if tall else 0.7), second, legs))
            c = (s[..., :1] * cloth + s[..., 1:2] * other + s[..., 2:3] * v(0.6, 0.36, 0.25))
            nx, ny = n[..., 0] * 2 - 1, n[..., 1] * 2 - 1
            nz = np.sqrt(np.maximum(0, 1 - nx * nx - ny * ny))
            lit = (0.55 + 0.35 * ny + 1.4 * np.maximum(0, nx * 0.5 + ny * 0.6 + nz * 0.6)) * n[..., 2] * 1.25
            out[a:b, x0:x1] = c * lit[..., None] + out[a:b, x0:x1] * (1 - s[..., 6:7])
    Image.fromarray((np.clip(out, 0, 1) ** (1 / 2.2) * 255).astype(np.uint8)).resize((SIZE * 2, SIZE * 2), Image.LANCZOS).save(to)


if __name__ == '__main__':
    main()
