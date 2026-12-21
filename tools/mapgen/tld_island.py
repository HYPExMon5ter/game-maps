"""The Long Dark's regions laid out as one island: each region and transition zone turned
and moved so that its exits meet the places they lead to.

Each scene has coordinates of its own; on the atlas

    atlas (east, north) = R(rotation) (x, z) + offset

with R counter-clockwise seen from above (east = +x, north = +z). The game's regions don't
fit together exactly, so the layout is a least-squares fit (`solve`) of:

- *joins*: where an exit of one region lets the player out in the next (`LoadScene` with its
  arrival point) should be where that exit is;
- *passages*: two regions joined through a cave, mine or the dam are as far apart as the
  way through it is long, give or take;
- *room*: what's in one region (its plants, gear, wildlife areas, labels...) stays clear of
  what's in another;
- and, weakly, how the game's own world map has them: where each is, and its map's turn.

Interiors are placed off the island by `place_interiors`. Pure geometry, no game files:
`tld.py` feeds it the world export.
"""
from __future__ import annotations

import math
from collections import defaultdict, deque
from dataclasses import dataclass

import numpy as np

# Where the game's world map (`SelectRegionItem` prefabs, their "Highlight" positions; y
# north) has each region, and transition zones between the regions they join, in its units.
WORLD_MAP_SCALE = 15.0  # metres a unit
ANCHORS = {
    "AshCanyonRegion": (394, 302),
    "BlackrockRegion": (125, 260),
    "CanneryRegion": (-78, -191),
    "TracksRegion": (-404, -62),
    "CoastalRegion": (182, -204),
    "WhalingStationRegion": (383, -248),
    "MarshRegion": (-251, -36),
    "MountainTownRegion": (-275, 112),
    "LakeRegion": (-88, 20),
    "RuralRegion": (134, 47),
    "RiverValleyRegion": (-315, 286),
    "CrashMountainRegion": (328, 187),
    "RavineTransitionZone": (20, -90),
    "DamRiverTransitionZoneB": (20, 60),
    "HighwayTransitionZone": (290, -230),
    "CanyonRoadTransitionZone": (130, 120),
    "BlackrockTransitionZone": (128, 190),
}

# What says where a region's playable land is (`room`).
CONTENT = {"plant", "gear", "container", "spawn", "mapdetail", "bed", "cairn", "carcass", "rope", "den", "collectible", "vista", "fishing", "stove"}
ROOM_CELL = 50.0  # metres between the points that stand for a region's land
ROOM = 80.0  # metres kept between two regions' land, at least
# Land this close to an exit into the next region is left out of `room`: there the two are
# meant to touch.
JOIN_REACH = 80.0
FIELD_CELL = 25.0  # metres between the samples of a region's `Distances`
PASSAGE_SLACK = 0.5  # how much a passage's length counts
# A way through interiors shorter than this is one scene several regions share (a prepper
# cache, a trailer, a house used in two places), which joins nothing.
SHORTEST_PASSAGE = 40.0

# Weights, in residual metres per unit.
JOIN_WEIGHT = 1.0
PASSAGE_WEIGHT = 0.25
ROOM_WEIGHT = 1.0
TURN_WEIGHT = 6.0  # per degree from the game's own map's turn
PLACE_WEIGHT = 0.02  # per metre from where the game's world map has it
MAX_EVALUATIONS = 4000  # per fit: each step costs one evaluation per unknown (3 a region)


def rotate(x, z, degrees: float):
    t = math.radians(degrees)
    c, s = math.cos(t), math.sin(t)
    return x * c - z * s, x * s + z * c


def to_atlas(slot: dict, x, z):
    e, n = rotate(x, z, slot.get("rotation", 0.0))
    return e + slot["offset"][0], n + slot["offset"][1]


@dataclass
class Join:
    """`a`'s local point `at_a` and `b`'s local point `at_b` are one place (`length` 0), or
    `length` metres apart through an interior."""

    a: str
    at_a: tuple[float, float]
    b: str
    at_b: tuple[float, float]
    length: float = 0.0
    through: str = ""

    @property
    def passage(self) -> bool:
        return bool(self.through)


def _xz(p) -> tuple[float, float]:
    return float(p[0]), float(p[2])


def doors(world: dict, scene: str) -> list[dict]:
    return [e for e in world["scenes"][scene]["entries"] if e["kind"] == "door" and e["props"]["target"] in world["scenes"]]


def arrival(world: dict, scene: str, name: str, near: list[tuple[float, float]]) -> tuple[float, float] | None:
    """Where `scene` lets a player out by `name`: of several, the one nearest `near`."""
    spots = [_xz(e["position"]) for e in world["scenes"][scene]["entries"] if e["kind"] == "arrival" and e["name"] == name]
    if not spots:
        return None
    if not near:
        return spots[0]
    return min(spots, key=lambda s: min(math.dist(s, n) for n in near))


def joins(world: dict, regions: set[str]) -> list[Join]:
    """Every join between two regions: their exits into each other, and the ways through
    interiors that lead from one to another (a chain of them, like the dam)."""
    out: list[Join] = []
    for a in sorted(regions):
        for e in doors(world, a):
            b = e["props"]["target"]
            if b not in regions or b == a:
                continue
            back = [_xz(d["position"]) for d in doors(world, b) if d["props"]["target"] == a]
            spot = arrival(world, b, e["props"]["arrival"], back)
            if spot is None and back:
                spot = back[0]  # no arrival by that name: the door back is beside it
            if spot is not None:
                out.append(Join(a, _xz(e["position"]), b, spot))
    # Through interiors: from a region's door into one, along interiors, to a door of another
    # region. The way's length is the sum of each interior's from the door in to the door out.
    seen: set[tuple[str, str, str]] = set()
    for a in sorted(regions):
        for e in doors(world, a):
            first = e["props"]["target"]
            if first in regions:
                continue
            queue = deque([(first, a, 0.0, (first,))])
            while queue:
                scene, came, length, path = queue.popleft()
                inside = doors(world, scene)
                ins = [_xz(d["position"]) for d in inside if d["props"]["target"] == came] or [_xz(d["position"]) for d in inside[:1]]
                for d in inside:
                    target = d["props"]["target"]
                    if target == came or target in path or target == scene:
                        continue
                    leg = min(math.dist(_xz(d["position"]), i) for i in ins) if ins else 0.0
                    if target in regions:
                        key = (min(a, target), max(a, target), path[0])
                        if target != a and key not in seen and length + leg >= SHORTEST_PASSAGE:
                            seen.add(key)
                            out_door = [_xz(x["position"]) for x in doors(world, target) if x["props"]["target"] == path[-1]]
                            if out_door:
                                out.append(Join(a, _xz(e["position"]), target, out_door[0], length + leg, "/".join(path)))
                    elif len(path) < 4:
                        queue.append((target, scene, length + leg, (*path, target)))
    return out


def land(world: dict, scene: str) -> np.ndarray:
    """Points that stand for a region's playable land: one per `ROOM_CELL` square that
    has something of the game's in it, or a wildlife area's middle."""
    pts = [_xz(e["position"]) for e in world["scenes"][scene]["entries"] if e["kind"] in CONTENT]
    if not pts:
        pts = [_xz(e["position"]) for e in world["scenes"][scene]["entries"]]
    cells = {(round(x / ROOM_CELL), round(z / ROOM_CELL)) for x, z in pts}
    return np.array(sorted(cells), np.float64) * ROOM_CELL


class Distances:
    """How far a region's land is from any spot in its own coordinates, as a smooth field
    (bilinear between `FIELD_CELL` samples): a fit can follow it, where nearest points jump."""

    def __init__(self, pts: np.ndarray):
        from scipy import ndimage

        self.low = pts.min(axis=0) - ROOM * 2
        size = np.ceil((pts.max(axis=0) + ROOM * 2 - self.low) / FIELD_CELL).astype(int) + 1
        grid = np.ones((size[0], size[1]), bool)
        cells = np.round((pts - self.low) / FIELD_CELL).astype(int)
        grid[cells[:, 0], cells[:, 1]] = False
        self.field = ndimage.distance_transform_edt(grid) * FIELD_CELL

    def __call__(self, x, z) -> np.ndarray:
        from scipy import ndimage

        at = np.stack([(np.asarray(x) - self.low[0]) / FIELD_CELL, (np.asarray(z) - self.low[1]) / FIELD_CELL])
        # Beyond the field it's at least as far as its edge.
        return ndimage.map_coordinates(self.field, at, order=1, mode="nearest")


@dataclass
class Region:
    scene: str
    center: tuple[float, float]  # local x, z of the middle of its map in the game
    angle: float  # the game's map's turn
    world: str = ""  # the game's world map it's on (`tld_game.RegionMap.world`)
    # Where that world map's region select screen has it, in its units (y north), if it does.
    anchor: tuple[float, float] | None = None


def at_anchor(r: Region, anchor: tuple[float, float], shift=(0.0, 0.0)) -> dict:
    """`r`'s slot with the middle of its map where the game's world map has it (moved by
    `shift`), at its map's turn."""
    cx, cz = rotate(*r.center, r.angle)
    return {"rotation": r.angle, "offset": (anchor[0] * WORLD_MAP_SCALE + shift[0] - cx, anchor[1] * WORLD_MAP_SCALE + shift[1] - cz)}


def crossing(j: Join, regions: dict[str, Region]) -> bool:
    """Whether a join is a way across to another land: through an interior, between regions
    on two of the game's world maps. Iron Road's Cauldron Island is reached from Desolation
    Point through a tunnel into its lighthouse, 80 m long in the game: fitted like a cave,
    the island would lie on top of Great Bear. (The Far Territory, another world map too, is
    joined by a region exit: its land goes on from Broken Railroad's.)"""
    a, b = regions.get(j.a), regions.get(j.b)
    return j.passage and a is not None and b is not None and a.world != b.world


def starts(regions: list[Region], links: list[Join], known: dict[str, dict]) -> tuple[dict[str, dict], set[str]]:
    """Where each region's fit starts: `known` slots as they are; a region Great Bear's world
    map has (`ANCHORS`) there, at its map's turn; and the rest (the DLCs' regions, on world
    maps of their own) one join at a time from a region already placed, at their map's turn,
    so the join's two ends meet. Once one region of a world map is placed so, the others its
    select screen has (`Region.anchor`) go where that screen has them, from it: the Far
    Territory's regions all hang off Transfer Pass's exits, a few hundred metres apart, and
    put there they would lie on top of each other. Also says which went by a select screen."""
    out = dict(known)
    mapped: set[str] = set()
    for r in regions:
        if r.scene not in out and r.scene in ANCHORS:
            out[r.scene] = at_anchor(r, ANCHORS[r.scene])
    by = {r.scene: r for r in regions}
    # Exits first: a way through an interior is a looser join.
    ordered = sorted(links, key=lambda j: j.passage)
    placed = True
    while placed:
        placed = False
        for j in ordered:
            for here, at_here, there, at_there in ((j.a, j.at_a, j.b, j.at_b), (j.b, j.at_b, j.a, j.at_a)):
                if here in out and there not in out and there in by:
                    e, n = to_atlas(out[here], *at_here)
                    t = by[there]
                    x, z = rotate(*at_there, t.angle)
                    out[there] = {"rotation": t.angle, "offset": (e - x, n - z)}
                    placed = True
                    if t.anchor is not None:
                        mid = to_atlas(out[there], *t.center)
                        shift = (mid[0] - t.anchor[0] * WORLD_MAP_SCALE, mid[1] - t.anchor[1] * WORLD_MAP_SCALE)
                        for r in regions:
                            if r.world == t.world and r.anchor is not None and r.scene not in out:
                                out[r.scene] = at_anchor(r, r.anchor, shift)
                                mapped.add(r.scene)
    missing = sorted(r.scene for r in regions if r.scene not in out)
    if missing:
        raise ValueError(f"no join leads to {', '.join(missing)}, and the world map doesn't place them")
    return out, mapped


def loosened(j: Join, slots: dict[str, dict]) -> Join:
    """`j` as a way as long as `slots` have it, or its own length if longer: the join of a
    region placed by its world map's select screen (`starts`). The game cuts those ways
    short: walked as one, Forsaken Airfield would cover half of Transfer Pass."""
    gap = math.dist(to_atlas(slots[j.a], *j.at_a), to_atlas(slots[j.b], *j.at_b))
    return Join(j.a, j.at_a, j.b, j.at_b, max(j.length, gap), j.through or "the world map")


SEA = 1000.0  # metres of open sea kept round a land of its own
SEA_STEP = 250.0  # metres between the spots tried for it
SEA_REACH = 40000.0  # metres from the way across within which a spot is looked for


def joined(start: set[str], links: list[Join]) -> set[str]:
    """`start` and every region a join leads to from it, however many joins away."""
    out, grew = set(start), True
    while grew:
        grew = False
        for j in links:
            for here, there in ((j.a, j.b), (j.b, j.a)):
                if here in out and there not in out:
                    out.add(there)
                    grew = True
    return out


def layout(regions: list[Region], links: list[Join], lands: dict[str, np.ndarray], fixed: dict[str, dict] | None = None,
           avoid: list[tuple[float, float, float, float]] = ()) -> dict[str, dict]:
    """Every region's slot but `fixed`'s. The land the game's world map places (`ANCHORS`)
    or `fixed` has, and whatever joins lead on to from it, is fitted as one (`solve`). A land
    only a crossing leads to (`crossing`) is fitted on its own, then put out at sea as a
    whole (`offshore`), clear of `avoid` too (west, south, east, north boxes: the interiors)."""
    fixed = fixed or {}
    by = {r.scene: r for r in regions}
    crossings = [j for j in links if crossing(j, by)]
    links = [j for j in links if not crossing(j, by)]
    reached = joined(set(fixed) | {r.scene for r in regions if r.scene in ANCHORS}, links)
    main = [r for r in regions if r.scene in reached]
    slots = dict(fixed)
    if any(r.scene not in fixed for r in main):
        slots.update(solve(main, links, lands, fixed=fixed))
    rest = [r for r in regions if r.scene not in reached]
    while rest:
        group = joined({rest[0].scene}, links)
        first = {rest[0].scene: {"rotation": rest[0].angle, "offset": (0.0, 0.0)}}
        part = [r for r in rest if r.scene in group]
        fitted = {**first, **(solve(part, links, lands, fixed=first) if len(part) > 1 else {})}
        slots.update(offshore(fitted, lands, slots, crossings, avoid))
        rest = [r for r in rest if r.scene not in group]
    return {n: s for n, s in slots.items() if n not in fixed}


def offshore(group: dict[str, dict], lands: dict[str, np.ndarray], placed: dict[str, dict], crossings: list[Join],
             avoid: list[tuple[float, float, float, float]] = ()) -> dict[str, dict]:
    """`group`'s slots (a land of its own, fitted among itself) all moved alike to the spot
    nearest the way across to it (`crossings` from a `placed` region) with `SEA` metres of
    open sea between its land and any other's, and `avoid`'s boxes."""
    from scipy.spatial import cKDTree

    way = next(((j.a, j.at_a, j.b, j.at_b) for j in crossings if j.a in placed and j.b in group), None) \
        or next(((j.b, j.at_b, j.a, j.at_a) for j in crossings if j.b in placed and j.a in group), None)
    if way is None:
        raise ValueError(f"nothing leads to {', '.join(sorted(group))}")
    land, at_land, isle, at_isle = way
    to = np.array(to_atlas(placed[land], *at_land)) - np.array(to_atlas(group[isle], *at_isle))
    pts = np.concatenate([np.stack(to_atlas(group[n], lands[n][:, 0], lands[n][:, 1]), -1) for n in group])
    others = np.concatenate([np.stack(to_atlas(placed[n], lands[n][:, 0], lands[n][:, 1]), -1) for n in placed if n in lands])
    tree = cKDTree(others)
    lo, hi = pts.min(axis=0) - SEA, pts.max(axis=0) + SEA
    steps = np.arange(-SEA_REACH, SEA_REACH + 1, SEA_STEP)
    dx, dz = np.meshgrid(steps, steps)
    order = np.argsort(np.hypot(dx, dz), axis=None)
    for k in order:
        shift = to + (dx.flat[k], dz.flat[k])
        a, b = lo + shift, hi + shift
        if any(a[0] < box[2] and box[0] < b[0] and a[1] < box[3] and box[1] < b[1] for box in avoid):
            continue
        if np.isfinite(tree.query(pts + shift, distance_upper_bound=SEA)[0]).any():
            continue
        return {n: {"rotation": s["rotation"], "offset": [round(float(s["offset"][0] + shift[0]), 1), round(float(s["offset"][1] + shift[1]), 1)]}
                for n, s in group.items()}
    raise ValueError(f"no open sea for {', '.join(sorted(group))} within {SEA_REACH:.0f} m")


def solve(regions: list[Region], links: list[Join], lands: dict[str, np.ndarray], iterations: int = 2,
          fixed: dict[str, dict] | None = None) -> dict[str, dict]:
    """Each region's slot (`offset`, `rotation`), fitted as the module says. `fixed`: slots
    kept as they are (a layout extended with a DLC's regions): only the others are fitted,
    and those not on the game's own world map are pulled towards where `starts` puts them."""
    from scipy.optimize import least_squares
    from scipy.spatial import cKDTree

    fixed = fixed or {}
    free = [r for r in regions if r.scene not in fixed]
    names = [r.scene for r in free]
    every = names + sorted(fixed)  # the free ones first: index i < len(names) is x's
    index = {n: i for i, n in enumerate(every)}
    fields = {n: Distances(lands[n]) for n in every}
    # Joins whose two ends are kept as they are say nothing the fit can change.
    links = [j for j in links if j.a in index and j.b in index and not (j.a in fixed and j.b in fixed)]
    begin, mapped = starts(regions, links, fixed)
    links = [loosened(j, begin) if j.a in mapped or j.b in mapped else j for j in links]
    ends: dict[tuple[str, str], list[tuple[float, float]]] = defaultdict(list)
    for j in links:
        if not j.passage:
            ends[(j.a, j.b)].append(j.at_a)
            ends[(j.b, j.a)].append(j.at_b)

    def apart(a: str, b: str) -> np.ndarray:
        """The land of `a` that has to keep clear of `b`'s: all but what's by an exit into it."""
        pts = lands[a]
        if ends[(a, b)]:
            pts = pts[cKDTree(np.array(ends[(a, b)])).query(pts)[0] >= JOIN_REACH]
        return pts

    aparts = {(a, b): apart(a, b) for a in every for b in every if a != b and (a in names or b in names)}
    x0 = np.array([v for n in names for v in (begin[n]["rotation"], *begin[n]["offset"])], np.float64)
    anchor = x0.copy()

    def slot(x, i):
        if i >= len(names):
            return fixed[every[i]]
        return {"rotation": x[3 * i], "offset": (x[3 * i + 1], x[3 * i + 2])}

    def place(x, i, pts):
        return np.stack(to_atlas(slot(x, i), pts[:, 0], pts[:, 1]), -1)

    pairs: list[tuple[int, int]] = []

    def residuals(x):
        out = []
        for j in links:
            ia, ib = index[j.a], index[j.b]
            pa = np.array(to_atlas(slot(x, ia), *j.at_a))
            pb = np.array(to_atlas(slot(x, ib), *j.at_b))
            if j.passage:
                gap = float(np.linalg.norm(pa - pb))
                out.append(PASSAGE_WEIGHT * max(gap - j.length * (1 + PASSAGE_SLACK), 0.0, j.length * (1 - PASSAGE_SLACK) - gap))
            else:
                out.extend(JOIN_WEIGHT * (pa - pb))
        for ia, ib in pairs:
            a, b = every[ia], every[ib]
            # This one's land brought into the other's own coordinates, to ask how far its is.
            sb = slot(x, ib)
            local = place(x, ia, aparts[(a, b)]) - np.array(sb["offset"])
            lx, lz = rotate(local[:, 0], local[:, 1], -sb["rotation"])
            out.extend(ROOM_WEIGHT * np.maximum(ROOM - fields[b](lx, lz), 0.0))
        for i, r in enumerate(free):
            out.append(TURN_WEIGHT * (x[3 * i] - r.angle))
            out.extend(PLACE_WEIGHT * (x[3 * i + 1: 3 * i + 3] - anchor[3 * i + 1: 3 * i + 3]))
        return np.array(out)

    scale = np.tile([5.0, 200.0, 200.0], len(names))
    # Joins first, then room between them, from where that left them: room alone pushes
    # regions into places the joins can't pull them back from.
    x = least_squares(residuals, x0, x_scale=scale, max_nfev=MAX_EVALUATIONS).x
    for _ in range(iterations):
        # Which regions may touch, from where they are now: the residuals' count stays put
        # within one fit.
        boxes = []
        for i, n in enumerate(every):
            p = place(x, i, lands[n])
            boxes.append((p.min(axis=0) - ROOM * 3, p.max(axis=0) + ROOM * 3))
        pairs[:] = [(i, k) for i in range(len(every)) for k in range(len(every))
                    if i != k and (every[i], every[k]) in aparts and len(aparts[(every[i], every[k])])
                    and (boxes[i][0] < boxes[k][1]).all() and (boxes[k][0] < boxes[i][1]).all()]
        x = least_squares(residuals, x, x_scale=scale, diff_step=1e-4, max_nfev=MAX_EVALUATIONS).x
    return {n: {"offset": [round(float(x[3 * i + 1]), 1), round(float(x[3 * i + 2]), 1)], "rotation": round(float(x[3 * i]), 2)}
            for i, n in enumerate(names)}


# --- interiors: off the island ----------------------------------------------------------

INTERIOR_GAP = 30.0  # metres between two interiors' plans
BAND_GAP = 250.0  # metres between the island and the interiors below it


def place_interiors(rects: dict[str, tuple[float, float, float, float]], order: list[str], west: float, top: float,
                    width: float) -> dict[str, dict]:
    """Slots for interiors (`rects`: what each one's plan covers, local min x, min z, max x,
    max z), not turned: in rows from (`west`, `top`) downwards, `width` metres wide, in
    `order` (by region, say), each row as tall as its tallest."""
    slots = {}
    x = y = row = 0.0
    for scene in order:
        x0, z0, x1, z1 = rects[scene]
        w, h = x1 - x0, z1 - z0
        if x > 0 and x + w > width:
            x, y, row = 0.0, y + row + INTERIOR_GAP, 0.0
        slots[scene] = {"offset": [round(west + x - x0, 1), round(top - y - z1, 1)], "rotation": 0.0}
        x += w + INTERIOR_GAP
        row = max(row, h)
    return slots


# --- territories: which region the island shows where -------------------------------------

TERRITORY_CELL = 8.0  # metres a cell of the territory grid
# Metres past its playable land a region's own ground still shows. Further out is the sea
# and the mountains no region has: the map's background.
ISLAND_REACH = 450.0
OUTLINE_TOLERANCE = 8.0  # metres an outline may stray from its cells, to keep it short
# Metres over which the distances to land are smoothed: more and a narrow region gives its
# land away to the one along it (Winding River its dam). The Far Territory's track sections
# run into each other: less would cut the last of them in two, and an outline is one piece.
SMOOTHING = 30.0
SMOOTHING_OF = {"IslandATrackSection4": 60.0, "IslandATrackSection5": 60.0, "IslandATrackSection6": 60.0}


@dataclass
class Grid:
    """A square of the atlas cut into `cell`-metre cells, row 0 at the north."""

    min_east: float
    min_north: float
    cell: float
    size: int

    def centres(self) -> tuple[np.ndarray, np.ndarray]:
        """East and north of every cell's centre, [size, size] each."""
        east = self.min_east + (np.arange(self.size) + 0.5) * self.cell
        north = self.min_north + self.size * self.cell - (np.arange(self.size) + 0.5) * self.cell
        return np.meshgrid(east, north)

    def cell_of(self, east, north) -> tuple[np.ndarray, np.ndarray]:
        """Row and column of atlas points."""
        col = np.floor((np.asarray(east) - self.min_east) / self.cell).astype(int)
        row = np.floor((self.min_north + self.size * self.cell - np.asarray(north)) / self.cell).astype(int)
        return row, col


def territories(slots: dict[str, dict], lands: dict[str, np.ndarray], grounds: dict[str, tuple[float, float, float, float]],
                grid: Grid) -> tuple[np.ndarray, np.ndarray]:
    """Which region each cell of `grid` shows (index into `sorted(slots)`, -1: none), and how
    far it is from that region's land (metres). A cell is the region's whose land is nearest,
    within `ISLAND_REACH` and on that region's ground (`grounds`: its terrain's local min x,
    min z, max x, max z). Each region keeps the one piece that has its land, with the holes
    in it filled."""
    from scipy import ndimage

    names = sorted(slots)
    east, north = grid.centres()
    best = np.full((grid.size, grid.size), np.inf, np.float32)
    owner = np.full((grid.size, grid.size), -1, np.int16)
    for i, name in enumerate(names):
        pts = lands[name]
        e, n = to_atlas(slots[name], pts[:, 0], pts[:, 1])
        row, col = grid.cell_of(e, n)
        ok = (row >= 0) & (row < grid.size) & (col >= 0) & (col < grid.size)
        empty = np.ones((grid.size, grid.size), bool)
        empty[row[ok], col[ok]] = False
        # A land point stands for its whole cell of `ROOM_CELL` metres.
        distance = np.maximum(ndimage.distance_transform_edt(empty) * grid.cell - ROOM_CELL / 2, 0).astype(np.float32)
        # Where two regions' land overlaps, the nearest jumps from one to the other cell by
        # cell: smoothed, the split between them is a line.
        distance = ndimage.gaussian_filter(np.minimum(distance, 2 * ISLAND_REACH), SMOOTHING_OF.get(name, SMOOTHING) / grid.cell)
        slot = slots[name]
        lx, lz = rotate(east - slot["offset"][0], north - slot["offset"][1], -slot["rotation"])
        x0, z0, x1, z1 = grounds[name]
        distance[(lx < x0) | (lx > x1) | (lz < z0) | (lz > z1)] = np.inf
        closer = (distance < best) & (distance <= ISLAND_REACH)
        best[closer] = distance[closer]
        owner[closer] = i
    for i, name in enumerate(names):
        mine = owner == i
        pieces, count = ndimage.label(mine)
        if count > 1:
            pts = lands[name]
            row, col = grid.cell_of(*to_atlas(slots[name], pts[:, 0], pts[:, 1]))
            ok = (row >= 0) & (row < grid.size) & (col >= 0) & (col < grid.size)
            found = pieces[row[ok], col[ok]]
            keep = np.bincount(found[found > 0], minlength=count + 1).argmax()
            owner[mine & (pieces != keep)] = -1
    # What the island closes round (and the bits just taken away) goes to the nearest region.
    island = owner >= 0
    holes = ndimage.binary_fill_holes(island) & ~island
    if holes.any():
        _, (rows, cols) = ndimage.distance_transform_edt(~island, return_indices=True)
        owner[holes] = owner[rows[holes], cols[holes]]
    best[owner < 0] = np.inf
    return owner, best


def outline_box(mask: np.ndarray, grid: Grid) -> tuple[float, float, float, float]:
    """What a piece of cells covers on the atlas: west, south, east, north."""
    rows, cols = np.nonzero(mask)
    top = grid.min_north + grid.size * grid.cell
    return (grid.min_east + cols.min() * grid.cell, top - (rows.max() + 1) * grid.cell,
            grid.min_east + (cols.max() + 1) * grid.cell, top - rows.min() * grid.cell)


def outline(mask: np.ndarray, grid: Grid, tolerance: float = OUTLINE_TOLERANCE) -> list[list[float]]:
    """The edge of one piece of cells (no holes) as a polygon on the atlas: [[east, north], ...],
    counter-clockwise, simplified to within `tolerance` metres."""
    # Each cell edge with the piece on its left, from corner to corner (x right, y up).
    rows, cols = mask.shape
    padded = np.pad(mask, 1)
    nxt: dict[tuple[int, int], list[tuple[int, int]]] = defaultdict(list)
    for r, c in zip(*np.nonzero(mask)):
        pr, pc = r + 1, c + 1
        y0, y1, x0, x1 = rows - r - 1, rows - r, c, c + 1  # corners, y up
        if not padded[pr + 1, pc]:
            nxt[(x0, y0)].append((x1, y0))  # south edge, eastwards
        if not padded[pr, pc + 1]:
            nxt[(x1, y0)].append((x1, y1))  # east edge, northwards
        if not padded[pr - 1, pc]:
            nxt[(x1, y1)].append((x0, y1))  # north edge, westwards
        if not padded[pr, pc - 1]:
            nxt[(x0, y1)].append((x0, y0))  # west edge, southwards
    if not nxt:
        return []
    start = min(nxt)
    loop = [start]
    here, heading = start, None
    while True:
        options = nxt[here]
        if len(options) == 1:
            step = options.pop()
        else:
            # Where two diagonal cells touch at a corner: turn left, staying on this cell's edge.
            def turn(to):
                d = (to[0] - here[0], to[1] - here[1])
                return 0 if heading is None else (heading[0] * d[1] - heading[1] * d[0])
            step = max(options, key=turn)
            options.remove(step)
        heading = (step[0] - here[0], step[1] - here[1])
        here = step
        if here == start:
            break
        loop.append(here)
    pts = np.array(loop, np.float64)
    pts = _simplify(np.vstack([pts, pts[:1]]), tolerance / grid.cell)[:-1]
    return [[round(grid.min_east + x * grid.cell, 1), round(grid.min_north + y * grid.cell, 1)] for x, y in pts]


def _simplify(pts: np.ndarray, tolerance: float) -> np.ndarray:
    """Douglas-Peucker, keeping both ends."""
    if len(pts) < 3:
        return pts
    keep = np.zeros(len(pts), bool)
    keep[0] = keep[-1] = True
    stack = [(0, len(pts) - 1)]
    while stack:
        a, b = stack.pop()
        if b - a < 2:
            continue
        seg = pts[b] - pts[a]
        rel = pts[a + 1:b] - pts[a]
        length = np.hypot(*seg)
        if length == 0:
            dist = np.hypot(rel[:, 0], rel[:, 1])
        else:
            dist = np.abs(seg[0] * rel[:, 1] - seg[1] * rel[:, 0]) / length
        k = int(dist.argmax())
        if dist[k] > tolerance:
            keep[a + 1 + k] = True
            stack += [(a, a + 1 + k), (a + 1 + k, b)]
    return pts[keep]


def inside(polygon, east: float, north: float) -> bool:
    """Whether a point is in a polygon ([[east, north], ...]), by the even-odd rule."""
    hit = False
    n = len(polygon)
    for i in range(n):
        (x0, y0), (x1, y1) = polygon[i], polygon[(i + 1) % n]
        if (y0 > north) != (y1 > north) and east < x0 + (north - y0) * (x1 - x0) / (y1 - y0):
            hit = not hit
    return hit


def nearest_inside(polygon, east: float, north: float, inset: float = 2.0) -> tuple[float, float]:
    """A point in the polygon: this one, or the nearest on its edge, `inset` metres in."""
    if inside(polygon, east, north):
        return east, north
    best, at = math.inf, (east, north)
    n = len(polygon)
    for i in range(n):
        a, b = np.array(polygon[i], float), np.array(polygon[(i + 1) % n], float)
        ab = b - a
        t = float(np.clip(np.dot((east, north) - a, ab) / max(float(np.dot(ab, ab)), 1e-12), 0, 1))
        p = a + t * ab
        d = math.dist(p, (east, north))
        if d < best:
            best, at = d, (float(p[0]), float(p[1]))
    # On past the edge, the way the point came in from.
    away = np.array(at) - (east, north)
    away = away / max(float(np.linalg.norm(away)), 1e-9)
    return float(at[0] + away[0] * inset), float(at[1] + away[1] * inset)


def join_errors(slots: dict[str, dict], links: list[Join]) -> list[tuple[Join, float]]:
    """How far apart each join's two ends are on the atlas (less the passage's length)."""
    out = []
    for j in links:
        gap = math.dist(to_atlas(slots[j.a], *j.at_a), to_atlas(slots[j.b], *j.at_b))
        out.append((j, gap - j.length if j.passage else gap))
    return out


@dataclass
class Step:
    """Going from scene `a` into scene `b` through a door: the player stands at height `at_a`
    in `a`'s coordinates before it and `at_b` in `b`'s after it."""

    a: str
    at_a: float
    b: str
    at_b: float
    through: bool = False  # one of the two is an interior on the way between regions


def _standing(world: dict, scene: str, name: str, near: list[float]) -> list[float] | None:
    """Of the arrivals called `name` in `scene`, the one nearest `near` (x, y, z)."""
    spots = [e["position"] for e in world["scenes"][scene]["entries"] if e["kind"] == "arrival" and e["name"] == name]
    return min(spots, key=lambda p: math.dist((p[0], p[2]), (near[0], near[2]))) if spots else None


def ways_between(world: dict) -> set[str]:
    """The interiors a way between two places goes through (the dam, the caves and mines
    between regions): those whose doors lead to two places or more, the very ones that lead
    into them. A scene the game uses for many places (the prepper caches) isn't one."""
    into: dict[str, set[str]] = defaultdict(set)
    for s in world["scenes"]:
        for d in doors(world, s):
            into[d["props"]["target"]].add(s)
    out = set()
    for s in world["scenes"]:
        if s in world["regions"]:
            continue
        leads = {d["props"]["target"] for d in doors(world, s)} - {s}
        if len(leads) >= 2 and into[s] - {s} == leads:
            out.add(s)
    return out


STEP_REACH = 60.0  # metres from a door that its side's arrival is looked for


def steps(world: dict) -> list[Step]:
    """Every door between regions, and into and out of the interiors on the ways between
    them, with the heights a player stands at on either side: the arrival the door names on
    the far side, and on the near side the arrival the way back names, if it's by the door,
    else the door's own height."""
    places = set(world["regions"]) | ways_between(world)
    out = []
    for a in sorted(places):
        for d in doors(world, a):
            b = d["props"]["target"]
            if b == a or b not in places:
                continue
            back = [x for x in doors(world, b) if x["props"]["target"] == a]
            there = _standing(world, b, d["props"]["arrival"], back[0]["position"] if back else d["position"])
            if there is None:
                continue
            here = None
            if back:
                way_back = min(back, key=lambda x: math.dist((x["position"][0], x["position"][2]), (there[0], there[2])))
                here = _standing(world, a, way_back["props"]["arrival"], d["position"])
                if here is not None and math.dist((here[0], here[2]), (d["position"][0], d["position"][2])) > STEP_REACH:
                    here = None
            at_a = float(here[1] if here is not None else d["position"][1])
            out.append(Step(a, at_a, b, float(there[1]), through=not (a in world["regions"] and b in world["regions"])))
    return out


# How much a door through an interior and a region's sea being at the one sea's height count
# in the heights' fit, against one door straight from region to region: the regions' heights
# don't add up round every loop. In an interior, which is drawn on its own, a miss doesn't
# show; a sea out of level shows all along the coast, a door that doesn't meet only by it.
THROUGH_WEIGHT, SEA_WEIGHT = 0.3, 3.0
LIFT_ROUNDS = 60  # rounds of reweighting towards the fewest joins that don't meet


def lifts(world: dict, seas: dict[str, float]) -> tuple[dict[str, float], list[tuple[Step, float]]]:
    """How far (metres) each region is raised on the map so that its doors meet the places
    they lead to, and the regions' seas (`seas`: each one's height in its own coordinates)
    are one sea. The game's regions don't add up round every loop: the fit is weighted
    towards as many as can be meeting exactly (least absolute misses, by reweighted least
    squares), so the misses gather at a few doors, mostly in interiors. Each group of joined
    regions is raised as little as it can be: half of them up and half down. Also each step's
    miss, metres."""
    all_steps = steps(world)
    places = sorted({s.a for s in all_steps} | {s.b for s in all_steps} | set(seas))
    index = {p: i for i, p in enumerate(places)}
    sea = len(places)  # the one sea's height, an unknown too
    rows = len(all_steps) + len(seas)
    a = np.zeros((rows, sea + 1))
    b = np.zeros(rows)
    weight = np.zeros(rows)
    for k, s in enumerate(all_steps):
        a[k, index[s.a]], a[k, index[s.b]], b[k] = 1.0, -1.0, s.at_b - s.at_a
        weight[k] = THROUGH_WEIGHT if s.through else 1.0
    for k, (region, height) in enumerate(sorted(seas.items()), len(all_steps)):
        a[k, index[region]], a[k, sea], b[k] = 1.0, -1.0, -height
        weight[k] = SEA_WEIGHT
    # Unjoined places and a free height per group of joined ones: pinned at 0 by a whisper.
    a = np.vstack([a, np.eye(sea + 1) * 1e-6])
    b = np.concatenate([b, np.zeros(sea + 1)])
    weight = np.concatenate([weight, np.ones(sea + 1)])
    x = np.linalg.lstsq(a * weight[:, None], b * weight, rcond=None)[0]
    for _ in range(LIFT_ROUNDS):
        miss = np.abs(a @ x - b)
        w = np.sqrt(weight / np.maximum(miss, 1.0))
        w[-(sea + 1):] = 1.0
        x = np.linalg.lstsq(a * w[:, None], b * w, rcond=None)[0]
    regions = set(world["regions"])
    # Each group of joined places as little raised as it can be.
    parent = list(range(sea + 1))

    def root(i: int) -> int:
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    for s in all_steps:
        parent[root(index[s.a])] = root(index[s.b])
    for r in seas:
        parent[root(index[r])] = root(sea)
    groups: dict[int, list[int]] = defaultdict(list)
    for i in range(sea + 1):
        groups[root(i)].append(i)
    for members in groups.values():
        x[members] -= float(np.median([x[i] for i in members if i < sea and places[i] in regions] or [0.0]))
    out = {p: round(float(x[index[p]]), 1) for p in places if p in regions}
    misses = [(s, float(x[index[s.a]] + s.at_a - x[index[s.b]] - s.at_b)) for s in all_steps]
    return out, misses


def overlaps(slots: dict[str, dict], lands: dict[str, np.ndarray], room: float = ROOM / 2) -> list[tuple[str, str, int]]:
    """Pairs of regions some of whose land is closer than `room` to the other's: how many points."""
    from scipy.spatial import cKDTree

    placed = {n: np.stack(to_atlas(slots[n], lands[n][:, 0], lands[n][:, 1]), -1) for n in slots}
    out = []
    names = sorted(placed)
    for i, a in enumerate(names):
        tree = cKDTree(placed[a])
        for b in names[i + 1:]:
            close = sum(1 for d in tree.query(placed[b], distance_upper_bound=room)[0] if np.isfinite(d))
            if close:
                out.append((a, b, close))
    return out
