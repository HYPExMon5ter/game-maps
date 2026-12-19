"""The Long Dark's atlas: every region and interior laid out side by side on one map.

Each region and transition zone has coordinates of its own, as does every interior. The map
puts them all on one plane (`games/the-long-dark/atlas.json`), each scene in its own slot:

    atlas (east, north) = R(rotation) (x, z) + offset

with R counter-clockwise seen from above (east = +x, north = +z). A region's rotation is the
game's own (`RegionMap.angle`): its map art then goes in as drawn, only scaled. Interiors
keep their own orientation. Pure geometry, no game files: `tld.py` feeds it.
"""
from __future__ import annotations

import math
from dataclasses import dataclass

# Metres between two regions' maps, and between interiors and what's beside them.
REGION_GAP = 400.0
INTERIOR_GAP = 40.0
# Metres around an interior's floor plan, inside its slot.
INTERIOR_MARGIN = 8.0
# Interiors go in rows this much wider than their region's map, at most.
BAND_WIDTH = 1.0


def rotate(x: float, z: float, degrees: float) -> tuple[float, float]:
    """(x, z) turned counter-clockwise seen from above."""
    t = math.radians(degrees)
    c, s = math.cos(t), math.sin(t)
    return x * c - z * s, x * s + z * c


def to_atlas(scene: dict, x: float, z: float) -> tuple[float, float]:
    """A scene's local (x, z) on the atlas: (east, north)."""
    e, n = rotate(x, z, scene.get("rotation", 0.0))
    return e + scene["offset"][0], n + scene["offset"][1]


@dataclass
class Rect:
    min_east: float
    min_north: float
    max_east: float
    max_north: float

    @property
    def width(self) -> float:
        return self.max_east - self.min_east

    @property
    def height(self) -> float:
        return self.max_north - self.min_north

    def moved(self, de: float, dn: float) -> Rect:
        return Rect(self.min_east + de, self.min_north + dn, self.max_east + de, self.max_north + dn)

    def overlaps(self, other: Rect, gap: float = 0.0) -> bool:
        return (self.min_east < other.max_east + gap and other.min_east < self.max_east + gap
                and self.min_north < other.max_north + gap and other.min_north < self.max_north + gap)

    def union(self, other: Rect) -> Rect:
        return Rect(min(self.min_east, other.min_east), min(self.min_north, other.min_north),
                    max(self.max_east, other.max_east), max(self.max_north, other.max_north))


@dataclass
class Region:
    """A scene with map art: its art covers `size` metres (width, height) centred on the
    world point `center`, turned by `rotation`."""

    scene: str
    center: tuple[float, float]
    size: tuple[float, float]
    rotation: float
    anchor: tuple[float, float]  # where it roughly is on the game's world map, in metres


@dataclass
class Interior:
    """A scene drawn as a floor plan of what's in `bounds` (local x, z)."""

    scene: str
    region: str
    bounds: Rect


def region_rect(region: Region, offset: tuple[float, float]) -> Rect:
    """Where a region's map art goes on the atlas."""
    cx, cz = rotate(*region.center, region.rotation)
    cx, cz = cx + offset[0], cz + offset[1]
    w, h = region.size
    return Rect(cx - w / 2, cz - h / 2, cx + w / 2, cz + h / 2)


def pack_band(interiors: list[Interior], width: float) -> tuple[dict[str, tuple[float, float]], float, float]:
    """Rows of interiors, left to right then downwards, largest first: each interior's slot
    (its west and north edges, relative to the band's north-west corner), and the band's
    width and height."""
    slots: dict[str, tuple[float, float]] = {}
    x = y = row = used = 0.0
    for item in sorted(interiors, key=lambda i: (-i.bounds.height, -i.bounds.width, i.scene)):
        w = item.bounds.width + 2 * INTERIOR_MARGIN
        h = item.bounds.height + 2 * INTERIOR_MARGIN
        if x > 0 and x + w > width:
            x, y, row = 0.0, y + row + INTERIOR_GAP, 0.0
        slots[item.scene] = (x, -y)
        x += w + INTERIOR_GAP
        row = max(row, h)
        used = max(used, x - INTERIOR_GAP)
    return slots, used, (y + row) if slots else 0.0


def layout(regions: list[Region], interiors: list[Interior]) -> dict[str, dict]:
    """Every scene's slot: `offset` and `rotation`, regions as on the game's world map with
    their interiors in a band below each, nothing overlapping."""
    blocks: list[tuple[Region, Rect, dict[str, tuple[float, float]]]] = []
    by_region: dict[str, list[Interior]] = {}
    for item in interiors:
        by_region.setdefault(item.region, []).append(item)
    for region in regions:
        art = region_rect(region, (0.0, 0.0))
        slots, w, h = pack_band(by_region.get(region.scene, []), art.width * BAND_WIDTH)
        block = art if not slots else art.union(Rect(art.min_east, art.min_north - INTERIOR_GAP * 3 - h, art.min_east + w, art.min_north))
        blocks.append((region, block, slots))

    # Start where the world map has them, then push apart whatever overlaps, a little at a
    # time, the smaller one further. Deterministic: same input, same layout.
    centres = []
    for region, block, _ in blocks:
        art = region_rect(region, (0.0, 0.0))
        # The block's offset that puts the region's art centre at its anchor.
        ax, az = (art.min_east + art.max_east) / 2, (art.min_north + art.max_north) / 2
        centres.append([region.anchor[0] - ax, region.anchor[1] - az])
    for _ in range(2000):
        moved = False
        for i in range(len(blocks)):
            for j in range(i + 1, len(blocks)):
                a = blocks[i][1].moved(*centres[i])
                b = blocks[j][1].moved(*centres[j])
                if not a.overlaps(b, REGION_GAP):
                    continue
                # Push along the axis that needs the least.
                dx = min(a.max_east + REGION_GAP - b.min_east, b.max_east + REGION_GAP - a.min_east)
                dz = min(a.max_north + REGION_GAP - b.min_north, b.max_north + REGION_GAP - a.min_north)
                ca = ((a.min_east + a.max_east) / 2, (a.min_north + a.max_north) / 2)
                cb = ((b.min_east + b.max_east) / 2, (b.min_north + b.max_north) / 2)
                if dx <= dz:
                    sign = 1.0 if cb[0] >= ca[0] else -1.0
                    step = (dx / 2 + 1.0) * sign
                    centres[i][0] -= step
                    centres[j][0] += step
                else:
                    sign = 1.0 if cb[1] >= ca[1] else -1.0
                    step = (dz / 2 + 1.0) * sign
                    centres[i][1] -= step
                    centres[j][1] += step
                moved = True
        if not moved:
            break
    else:
        raise RuntimeError("regions still overlap after laying them out")

    out: dict[str, dict] = {}
    for (region, block, slots), (de, dn) in zip(blocks, centres):
        de, dn = round(de), round(dn)
        out[region.scene] = {"offset": [de, dn], "rotation": region.rotation}
        art = region_rect(region, (de, dn))
        top = art.min_north - INTERIOR_GAP * 3
        for item in by_region.get(region.scene, []):
            west, north = slots[item.scene]
            # The slot's north-west corner, then the interior's own bounds inside it.
            e0 = art.min_east + west + INTERIOR_MARGIN - item.bounds.min_east
            n0 = top + north - INTERIOR_MARGIN - item.bounds.max_north
            out[item.scene] = {"offset": [round(e0, 1), round(n0, 1)], "rotation": 0.0}
    return out


def scene_rect(entry: dict, local: Rect) -> Rect:
    """Where a scene's local rectangle lies on the atlas (the box around it, if turned)."""
    corners = [to_atlas(entry, x, z) for x in (local.min_east, local.max_east) for z in (local.min_north, local.max_north)]
    es, ns = [c[0] for c in corners], [c[1] for c in corners]
    return Rect(min(es), min(ns), max(es), max(ns))
