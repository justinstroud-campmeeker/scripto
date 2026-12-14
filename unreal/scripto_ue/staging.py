"""Where characters stand and where cameras go. Pure Python: vectors are (x, y, z) tuples in cm.

Unreal axes: X forward, Y right, Z up. Yaw is in degrees, 0 = facing +X, 90 = facing +Y.
"""

import math

EYE_HEIGHT = 150.0  # between standing (~165) and sitting on a bar stool (~140)
SPACING = 150.0  # fallback: characters without a mark stand in a row this far apart
SINGLE_DISTANCE = 230.0  # camera to subject, for a medium single (35 mm)
SINGLE_LATERAL = 55.0  # sideways offset, so singles sit over the other person's shoulder
SINGLE_FOCAL = 35.0
WIDE_FOCAL = 24.0
WIDE_MIN_DISTANCE = 450.0
WIDE_HEIGHT = 30.0  # wide camera sits a little above eye level


def add(a, b):
    return (a[0] + b[0], a[1] + b[1], a[2] + b[2])


def sub(a, b):
    return (a[0] - b[0], a[1] - b[1], a[2] - b[2])


def scale(a, s):
    return (a[0] * s, a[1] * s, a[2] * s)


def flat_unit(v, fallback=(1.0, 0.0, 0.0)):
    """v with z dropped, length 1."""
    n = math.hypot(v[0], v[1])
    return (v[0] / n, v[1] / n, 0.0) if n > 1e-3 else fallback


def forward(yaw):
    r = math.radians(yaw)
    return (math.cos(r), math.sin(r), 0.0)


def left_of(v):
    """v turned 90 degrees to the left, seen from above (Unreal is left-handed: left is -Y for +X)."""
    return (v[1], -v[0], 0.0)


def centroid(points):
    n = len(points)
    return (sum(p[0] for p in points) / n, sum(p[1] for p in points) / n, sum(p[2] for p in points) / n)


def yaw_towards(src, dst):
    return math.degrees(math.atan2(dst[1] - src[1], dst[0] - src[0]))


def look_rotation(src, dst):
    """(pitch, yaw) for a camera at src looking at dst."""
    d = sub(dst, src)
    yaw = math.degrees(math.atan2(d[1], d[0]))
    pitch = math.degrees(math.atan2(d[2], math.hypot(d[0], d[1])))
    return pitch, yaw


def fallback_spots(count):
    """Positions for characters with no mark: a row along Y, facing -X, so a wide from -X sees them."""
    first = -SPACING * (count - 1) / 2.0
    return [((0.0, first + i * SPACING, 0.0), 180.0) for i in range(count)]


class Stage:
    """The characters in one scene: where they stand at the start (feet) and which way they face."""

    def __init__(self, spots):
        # spots: [(character_id, ((x, y, z), yaw))], in the order characters appear
        pairs = list(spots.items()) if isinstance(spots, dict) else list(spots)
        self.spots = dict(pairs)
        self.order = [cid for cid, _ in pairs]

    def head(self, cid):
        return add(self.spots[cid][0], (0.0, 0.0, EYE_HEIGHT))

    def side(self):
        """The side of the line of action every camera stays on (the 180 degree rule)."""
        if len(self.order) >= 2:
            a, b = self.spots[self.order[0]][0], self.spots[self.order[1]][0]
            return left_of(flat_unit(sub(b, a)))
        if self.order:
            return forward(self.spots[self.order[0]][1])
        return (-1.0, 0.0, 0.0)

    def single(self, point, exclude=None):
        """A camera on `point` (a head, or a level actor's centre): returns (location, (pitch, yaw), focal)."""
        others = [self.head(c) for c in self.order if c != exclude]
        if others:
            toward = flat_unit(sub(centroid(others), point), fallback=self.side())
        elif exclude is not None:
            toward = forward(self.spots[exclude][1])
        else:
            toward = self.side()
        side = self.side()
        # Keep the sideways nudge on the same side of the line for every single.
        lateral = scale(side, SINGLE_LATERAL)
        loc = add(add(point, scale(toward, SINGLE_DISTANCE)), lateral)
        return loc, look_rotation(loc, point), SINGLE_FOCAL

    def wide(self):
        """A camera that sees everyone: returns (location, (pitch, yaw), focal)."""
        if not self.order:
            loc = (-WIDE_MIN_DISTANCE, 0.0, EYE_HEIGHT + WIDE_HEIGHT)
            return loc, look_rotation(loc, (0.0, 0.0, EYE_HEIGHT)), WIDE_FOCAL
        heads = [self.head(c) for c in self.order]
        mid = centroid(heads)
        spread = max(math.hypot(h[0] - mid[0], h[1] - mid[1]) for h in heads) * 2
        dist = max(WIDE_MIN_DISTANCE, spread * 1.4 + 250.0)
        loc = add(add(mid, scale(self.side(), dist)), (0.0, 0.0, WIDE_HEIGHT))
        return loc, look_rotation(loc, mid), WIDE_FOCAL
