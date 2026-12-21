"""The Long Dark's buildings, caves and mines in 3D, with the game's own models: the 3D view's
`underground` (see `mesh3d.py`), one model file per interior so the app loads only the one in
view.

Every interior Survival reaches is a scene of its own. Each is drawn whole, every floor of it,
and placed where `atlas.json` puts it on the map (`atlas (east, north) = R(rotation)(x, z) +
offset`, heights as they are), so the player and the pins, which the agent and
`tools/pins/tld.py` place the same way, are inside it. The atlas is read when this runs, never
written down here: run it again after the map is laid out anew.

What's left out:

- what's more than `REACH` metres past the places a player stands: the scenery seen through a
  building's windows, the outside of the hill a cave is in;
- what only casts shadows (the game's `_Shadow` copies of furniture), glass, decals and light
  shafts;
- loose gear (`GEAR_...`): which is there is up to the game, and the pins show it.

Ceilings and roofs face down or sit above the floor one is on: the app cuts away what's above
the player's level (`headroom`) and doesn't draw the backs of surfaces, so a building is seen
into from above and a cave's rock from outside doesn't hide it.

`index.json` gets `underground` and nothing else (the surface comes from another tool, in
either order):

    "underground": {"apart": true, "headroom": 2.4, "areas": [
        {"id": "FarmHouseA", "name": "Farmhouse", "min": [...], "max": [...], "rooms": [[...]],
         "floor": 0.2, "objects": {"file": "3d/interiors/FarmHouseA/objects.bin", ...}}]}

`apart`: the places are beside the map's land rather than under it. `floor`: the height of the
floor the way in leads onto, which the view looks at first.

Usage:
    python -I tools/mapgen/tld_interiors.py --game "D:/SteamLibrary/steamapps/common/TheLongDark" \
        --out games/the-long-dark [--work DIR] [--workers 4] [--only FarmHouseA ...]

It needs the world export the map step keeps in `--work` (default `<out>/build`), which it
makes if it isn't there, and Bun for packing the models (`models3d.py`).
"""
from __future__ import annotations

import argparse
import json
import math
import os
import re
import shutil
import sys
import time
from concurrent.futures import ProcessPoolExecutor

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import mesh3d  # noqa: E402
import tld  # noqa: E402
import tld_game  # noqa: E402
from models3d import Models  # noqa: E402
from tld_floorplan import BUILDING, CAVE  # noqa: E402
from unity_world import SHADOWS_ONLY, Hierarchy, collect_renderers, read_material, read_mesh, read_texture_rgba  # noqa: E402

FOLDER = "interiors"  # in 3d/
REACH = 6.0  # metres past the places a player stands that are drawn, as on the floor plans
BELOW, ABOVE = 4.0, 14.0  # metres under the lowest and over the highest of those places
# What's drawn of a model's surroundings: models longer than this many times the interior
# (the hills around a cave, a sky) are scenery.
LONGEST = 1.5
SMALLEST = 0.05  # metres: what's smaller (a coin, a bullet) is left out
NEAR = 0.6  # metres: what's smaller only shows close to the camera
TEXTURE_SIDE = 256  # pixels a side the textures are read at, for the larger pictures
# Pixels a metre the view gets to at most, close to a wall: every texture that shows is worth
# its larger picture.
CLOSEST = 400.0
# How far above the player's feet the app cuts everything away (metres). The Long Dark's floors
# are about 3.5 m apart and its ceilings 3.2 m over the floor: this is above the doors and
# below the floor over them, wherever the app rounds the player's height to.
HEADROOM = 2.4
LOOK = {"gain": 1.0, "gamma": 1.0}
UNLIT = (0.6, 0.6, 0.6, 1.0)
# Materials not drawn, by their shader: see-through, decals and light.
SEE_THROUGH = re.compile(r"Transparent|LightShaft|Decal|Particle|Additive", re.I)
# By their name: the cards that fake light coming in at windows and cave mouths.
GLOW_CARD = re.compile(r"^GLB_Glow", re.I)
# The fungus on the walls of ice caves, which glows turquoise in the game. Its material is
# see-through: drawn as a cut-out, where it's at least this solid.
FUNGUS = re.compile(r"Fungus", re.I)
FUNGUS_CLIP = 0.3
# Falling water: a cut-out where the game's own `_AlphaCut` says.
WATERFALL = re.compile(r"WaterFall", re.I)
# Terrain, cliffs, snow and trees: in a building, the scenery outside its windows.
SCENERY = re.compile(r"^TRN_")
CUTOUT = re.compile(r"Cutout", re.I)
GEAR = re.compile(r"(^|/)GEAR_")
# A cave's floor heights for the app's cut (`floors`): every this many metres, from what faces
# up at least this much, sampled at least this finely (metres).
FLOOR_CELL = 1.0
FLOOR_FACING = 0.7
FLOOR_SAMPLE = 0.7
NO_FLOOR = -32768  # in floors.bin


def log(message: str) -> None:
    print(message, flush=True)


# --- where an interior is -------------------------------------------------------------------


def atlas_matrix(entry: dict) -> np.ndarray:
    """From a scene's own coordinates to the map's (4x4, Unity's axes: east x, up y, north z):
    turned counter-clockwise seen from above by its rotation, then moved by its offset and
    raised by its lift (a region's: `tld_island.lifts`)."""
    t = math.radians(entry.get("rotation", 0.0))
    c, s = math.cos(t), math.sin(t)
    return np.array([[c, 0.0, -s, entry["offset"][0]], [0.0, 1.0, 0.0, entry.get("lift", 0.0)], [s, 0.0, c, entry["offset"][1]],
                     [0.0, 0.0, 0.0, 1.0]])


def extent(standing: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """The box (lowest corner, highest) of what's drawn of an interior: the places a player
    stands, `REACH` further around and from `BELOW` under them to `ABOVE` over them."""
    lo, hi = standing.min(axis=0), standing.max(axis=0)
    return lo - (REACH, BELOW, REACH), hi + (REACH, ABOVE, REACH)


def corners(low: np.ndarray, high: np.ndarray, matrix: np.ndarray) -> np.ndarray:
    """The 8 corners of a box, moved by `matrix` (4x4)."""
    box = np.array([[x, y, z] for x in (low[0], high[0]) for y in (low[1], high[1]) for z in (low[2], high[2])])
    return box @ matrix[:3, :3].T + matrix[:3, 3]


def shown(low: np.ndarray, high: np.ndarray, lo: np.ndarray, hi: np.ndarray) -> bool:
    """Whether a model whose bounds in the scene are `low`..`high` is part of an interior drawn
    within `lo`..`hi`: its middle is in there and it isn't scenery around it."""
    middle = (low + high) / 2
    longest = float((high - low)[[0, 2]].max())
    return bool((middle >= lo).all() and (middle <= hi).all() and longest <= LONGEST * float((hi - lo)[[0, 2]].max()))


def room(lo: np.ndarray, hi: np.ndarray, matrix: np.ndarray) -> list[float]:
    """A box on the map as the app has rooms: its middle, then half its extent along each of its
    own axes."""
    middle = matrix[:3, :3] @ ((lo + hi) / 2) + matrix[:3, 3]
    half = (hi - lo) / 2
    sides = [matrix[:3, :3] @ (np.eye(3)[i] * half[i]) for i in range(3)]
    return [round(float(v), 2) for v in (*middle, *np.concatenate(sides))]


# --- the models -----------------------------------------------------------------------------


class Textures:
    """The textures the materials name, read once each (row 0 is v = 0)."""

    def __init__(self, assets):
        self.assets = assets
        self.layers: list[np.ndarray] = []
        self.index: dict = {}

    def layer(self, ref) -> int:
        if ref not in self.index:
            rgba = read_texture_rgba(self.assets, ref, TEXTURE_SIDE)
            self.index[ref] = -1 if rgba is None else len(self.layers)
            if rgba is not None:
                self.layers.append(rgba)
        return self.index[ref]


class Interior:
    """Collects an interior's models: what each renderer shows, placed on the map. `mode` is
    the floor plan's (`tld.plan_input`): a building leaves the scenery outside out, a cave
    keeps where its floors are."""

    def __init__(self, assets, placed: np.ndarray, lo: np.ndarray, hi: np.ndarray, mode: str = BUILDING):
        self.assets, self.placed, self.lo, self.hi, self.mode = assets, placed, lo, hi, mode
        self.models = Models(SMALLEST, far=NEAR, closest=CLOSEST)
        self.textures = Textures(assets)
        self.meshes: dict = {}
        self.materials: dict = {}
        self.parts: dict = {}
        self.low = np.full(3, np.inf)
        self.high = np.full(3, -np.inf)
        self.triangles = 0
        self.floor_points: list[np.ndarray] = []

    def material(self, ref):
        """The `Models` material of a game material, or None for one that isn't drawn."""
        if ref is None:
            return self.models.material(-1, UNLIT, None)
        if ref not in self.materials:
            try:
                m = read_material(self.assets, ref)
            except Exception:  # one unreadable material shouldn't cost the interior
                m = None
            if m is None:
                self.materials[ref] = self.models.material(-1, UNLIT, None)
            elif FUNGUS.search(m.name) and m.texture:
                self.materials[ref] = self.models.material(self.textures.layer(m.texture), m.color, FUNGUS_CLIP, m.tiling, glow=1.0)
            elif (m.transparent or SEE_THROUGH.search(m.shader) or SEE_THROUGH.search(m.name) or GLOW_CARD.search(m.name)
                  or (self.mode == BUILDING and SCENERY.search(m.name))):
                self.materials[ref] = None
            else:
                layer = self.textures.layer(m.texture) if m.texture else -1
                # The game's cut-out shaders cut at half without saying so, and show both sides.
                clip = m.alpha_clip if m.alpha_clip is not None else (0.5 if CUTOUT.search(m.shader) else None)
                solid = not (m.two_sided or CUTOUT.search(m.shader))
                if WATERFALL.search(m.shader):
                    clip, solid = m.floats.get("_AlphaCut", 0.5), False
                self.materials[ref] = self.models.material(layer, m.color, clip, m.tiling, solid)
        return self.materials[ref]

    def add(self, rd) -> None:
        if rd.mesh not in self.meshes:
            try:
                self.meshes[rd.mesh] = read_mesh(self.assets, rd.mesh)
            except Exception:  # one unreadable mesh shouldn't cost the interior
                self.meshes[rd.mesh] = None
        md = self.meshes[rd.mesh]
        if md is None:
            return
        key = (rd.mesh, rd.parts.start, rd.parts.stop, tuple(rd.materials))
        if key not in self.parts:
            self.parts[key] = self._drawn(md, rd)
        parts, low, high = self.parts[key]
        if not parts:
            return
        matrix = np.asarray(rd.matrix, np.float64)
        box = corners(low, high, matrix)
        if not shown(box.min(axis=0), box.max(axis=0), self.lo, self.hi):
            return
        on_map = self.placed @ matrix
        if not self.models.standing(low, high, on_map[None, :3].astype(np.float32))[0]:
            return
        self.models.add(key, on_map[None, :3], lambda md=md, parts=parts: (md.positions, md.uv, parts))
        self.low = np.minimum(self.low, box.min(axis=0))
        self.high = np.maximum(self.high, box.max(axis=0))
        self.triangles += sum(len(t) for t, _ in parts)
        if self.mode == CAVE:
            self.floor_points.append(floor_points(md.positions, np.concatenate([t for t, _ in parts]), on_map))

    def _drawn(self, md, rd):
        """The triangles and material of each part of a mesh that's drawn, and their bounds."""
        parts = []
        for i, tri in enumerate(md.submeshes[rd.parts]):
            mat = self.material(rd.materials[min(i, len(rd.materials) - 1)] if rd.materials else None)
            if mat is not None and len(tri):
                parts.append((tri, mat))
        if not parts:
            return [], None, None
        used = md.positions[np.unique(np.concatenate([tri.reshape(-1) for tri, _ in parts]))]
        return parts, used.min(axis=0), used.max(axis=0)


def floor_points(positions: np.ndarray, triangles: np.ndarray, matrix: np.ndarray) -> np.ndarray:
    """Points ([n, 3], on the map) every `FLOOR_SAMPLE` metres or closer over the triangles of a
    mesh placed by `matrix` (3x4 or 4x4) that face up: what one could stand on."""
    m = np.asarray(matrix, np.float64)
    corners = (positions[triangles.reshape(-1)].astype(np.float64) @ m[:3, :3].T + m[:3, 3]).reshape(-1, 3, 3)
    normal = np.cross(corners[:, 1] - corners[:, 0], corners[:, 2] - corners[:, 0])
    if np.linalg.det(m[:3, :3]) < 0:
        normal = -normal
    length = np.linalg.norm(normal, axis=1)
    up = normal[:, 1] > FLOOR_FACING * np.maximum(length, 1e-12)
    corners = corners[up]
    if not len(corners):
        return np.zeros((0, 3))
    longest = np.linalg.norm(corners - np.roll(corners, 1, axis=1), axis=2).max(axis=1)
    steps = np.clip(np.ceil(longest / FLOOR_SAMPLE), 1, 64).astype(int)
    out = []
    for n in np.unique(steps):
        i, j = np.mgrid[0:n + 1, 0:n + 1].reshape(2, -1)
        keep = i + j <= n
        weights = np.stack([n - i[keep] - j[keep], i[keep], j[keep]], 1) / n  # [k, 3]
        out.append(np.einsum("kc,tcd->tkd", weights, corners[steps == n]).reshape(-1, 3))
    return np.concatenate(out)


def floor_grid(points: np.ndarray) -> tuple[float, float, np.ndarray] | None:
    """The lowest floor in every `FLOOR_CELL` square, or in one beside it, so that a wall
    reaches as high over the passage it stands by (west, south, [rows, columns] heights; NaN:
    none). Over a passage the app cuts away what's higher than that, whichever way the cave
    climbs or drops; rock overhead goes, rock beside it stays."""
    if not len(points):
        return None
    west, south = np.floor(points[:, [0, 2]].min(axis=0) / FLOOR_CELL) * FLOOR_CELL - FLOOR_CELL
    x = ((points[:, 0] - west) / FLOOR_CELL).astype(int)
    z = ((points[:, 2] - south) / FLOOR_CELL).astype(int)
    grid = np.full((z.max() + 2, x.max() + 2), np.inf)
    np.minimum.at(grid, (z, x), points[:, 1])
    padded = np.pad(grid, 1, constant_values=np.inf)
    rows, columns = grid.shape
    lowest = np.min([padded[dz:dz + rows, dx:dx + columns] for dz in range(3) for dx in range(3)], axis=0)
    return float(west), float(south), np.where(np.isfinite(lowest), lowest, np.nan)


def write_floors(path: str, heights: np.ndarray) -> None:
    """`floors.bin`: a cave's floor heights in decimetres, int16 little-endian, row 0 south,
    `NO_FLOOR` where there's none."""
    data = np.where(np.isnan(heights), NO_FLOOR, np.clip(np.round(heights * 10), NO_FLOOR + 1, 32767))
    with open(path, "wb") as f:
        f.write(data.astype("<i2").tobytes())


def drawn_renderers(assets, h: Hierarchy) -> list:
    """The scene part's renderers that show: not only casting shadows, not loose gear."""
    out = []
    for root in h.roots():
        for rd in collect_renderers(h, root):
            if GEAR.search(rd.path):
                continue
            out.append(rd)
    shadows = set()
    for tid, node in h.nodes.items():
        for cname, cid in node.components:
            if cname == "MeshRenderer" and assets.tt((h.key, cid)).get("m_CastShadows") == SHADOWS_ONLY:
                shadows.add(h.path(tid))
    return [rd for rd in out if rd.path not in shadows]


def build(job) -> dict | None:
    """One interior's models, packed into `<out>/3d/interiors/<scene>/`, and its entry in
    `underground.areas` (None when nothing of it is drawn)."""
    game, scene, name, parts, entry, mode, floor, standing, out, map_id = job
    started = time.time()
    assets = game.assets()
    standing = np.asarray(standing, np.float64)
    lo, hi = extent(standing)
    placed = atlas_matrix(entry)
    interior = Interior(assets, placed, lo, hi, mode)
    for path in parts:
        h = Hierarchy(assets, assets.asset(path))
        for rd in drawn_renderers(assets, h):
            interior.add(rd)
    if not interior.triangles:
        interior.models.discard()
        return None
    folder = os.path.join(out, "3d", FOLDER, scene)
    os.makedirs(folder, exist_ok=True)
    objects = interior.models.pack(interior.textures.layers, out, map_id, LOOK, f"{FOLDER}/{scene}/")
    # What's drawn, within the box of where a player can be.
    low, high = np.maximum(interior.low, lo), np.minimum(interior.high, hi)
    box = corners(low, high, placed)
    area = {
        "id": scene, "name": name,
        "min": box.min(axis=0).round(1).tolist(), "max": box.max(axis=0).round(1).tolist(),
        "rooms": [room(low, high, placed)],
        "floor": round(float(floor), 2),
        "objects": objects,
    }
    grid = floor_grid(np.concatenate(interior.floor_points)) if interior.floor_points else None
    if grid is not None:
        west, south, heights = grid
        write_floors(os.path.join(folder, "floors.bin"), heights)
        area["floors"] = {"file": f"3d/{FOLDER}/{scene}/floors.bin", "west": west, "south": south, "cell": FLOOR_CELL,
                          "columns": heights.shape[1], "rows": heights.shape[0]}
    size = sum(os.path.getsize(os.path.join(folder, f)) for f in os.listdir(folder))
    return {**area, "triangles": interior.triangles, "bytes": size, "seconds": round(time.time() - started)}


# --- main -----------------------------------------------------------------------------------


def interiors(atlas: dict, world: dict) -> list[str]:
    """The scenes the atlas has as interiors, that Survival reaches."""
    return sorted(s for s, e in atlas["scenes"].items() if e["kind"] == "interior" and s in world["scenes"])


def write_index(out: str, map_id: str, areas: list[dict]) -> None:
    """`underground` in `3d/index.json`, and nothing else of it."""
    listed = [{k: v for k, v in a.items() if k not in ("triangles", "bytes", "seconds")} for a in sorted(areas, key=lambda a: a["id"])]
    mesh3d.update_index(out, map_id, underground={"apart": True, "headroom": HEADROOM, "areas": listed})


def listed_areas(out: str, map_id: str) -> list[dict]:
    path = os.path.join(out, "3d", "index.json")
    if not os.path.exists(path):
        return []
    with open(path, encoding="utf-8") as f:
        return ((json.load(f).get("maps") or {}).get(map_id) or {}).get("underground", {}).get("areas", [])


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--game", required=True, help="The Long Dark's install folder")
    ap.add_argument("--out", required=True, help="games/the-long-dark")
    ap.add_argument("--work", help="where the map step keeps what it made (default <out>/build)")
    ap.add_argument("--workers", type=int, default=4, help="interiors read at once (each takes up to 2 GB)")
    ap.add_argument("--only", nargs="+", metavar="SCENE", help="only these interiors; the others stay as they are")
    args = ap.parse_args()
    started = time.time()
    work = os.path.join(args.work or os.path.join(args.out, "build"), tld.catalog_version(args.game))
    os.makedirs(work, exist_ok=True)
    game = tld_game.Game.open(args.game, os.path.join(work, "index.json"))
    world = tld.load_world(game, work, args.workers)
    with open(os.path.join(args.out, "atlas.json"), encoding="utf-8") as f:
        atlas = json.load(f)
    with open(os.path.join(args.out, "game.json"), encoding="utf-8") as f:
        map_id = json.load(f)["maps"][0]["id"]
    scenes = interiors(atlas, world)
    if args.only:
        unknown = sorted(set(args.only) - set(scenes))
        if unknown:
            sys.exit(f"not interiors on the atlas: {', '.join(unknown)}")
        scenes = sorted(args.only)
        kept = [a for a in listed_areas(args.out, map_id) if a["id"] not in scenes]
    else:
        kept = []
        shutil.rmtree(os.path.join(args.out, "3d", FOLDER), ignore_errors=True)
    for scene in scenes:
        shutil.rmtree(os.path.join(args.out, "3d", FOLDER, scene), ignore_errors=True)
    jobs = []
    for scene in scenes:
        mode, floor, standing = tld.plan_input(world, scene)
        entry = atlas["scenes"][scene]
        jobs.append((game, scene, entry["name"], world["scenes"][scene]["parts"], entry, mode, floor, standing, args.out, map_id))
    log(f"{len(jobs)} interiors, {args.workers} at once")
    made = []
    with ProcessPoolExecutor(args.workers) as pool:
        for scene, area in zip(scenes, pool.map(build, jobs)):
            if area is None:
                log(f"  {scene}: nothing to draw")
                continue
            made.append(area)
            log(f"  {scene}: {area['triangles']:,} triangles, {area['bytes'] / 1e6:.2f} MB ({area['seconds']} s)")
    write_index(args.out, map_id, kept + made)
    total = sum(a["bytes"] for a in made)
    log(f"{len(made)} interiors, {total / 1e6:.1f} MB ({time.time() - started:.0f} s)")


if __name__ == "__main__":
    main()
