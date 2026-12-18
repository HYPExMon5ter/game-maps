"""Sons of the Forest's caves, bunkers, cellars and snow caves for the underground 3D view, as
the game draws them: its own rock, rooms and props, each surface in its own colour.

Most of a cave's rock isn't in its scene: the floors, walls and ceilings are pieces the game
places from its list of everything on the island (`WorldObjectGroupCache`, the one
`sotf_scene.py` reads), at their real place under the ground. A cave is those pieces, and the
larger things its scenes hold (rocks, crates, bone piles). A bunker is its scene: rooms and
furniture. The cellars (small caves dug under the forest, in the scene with the island's
buildings) and the snow caves (their own scene, each with a shell of rock around it) are
built the same way.

Seen from above, the ceilings face away and aren't drawn, so the floors show through them.
What hangs from a ceiling (stalactites, icicles), what's see-through or cut out of a picture
(slime, gore, ropes), the rough black hulls around bunkers and snow caves and what's smaller
than `MIN_SIZE` is left out: from above it would only hide the floors. So are the surface's
rocks and plants that reach down to a cave: there's no ground over the caves to hide them.
Each model is the coarsest the game has of it, and the whole of an area is simplified once
more (`apps/overlay/scripts/simplify-mesh.ts`), the small ones less (`Detail`). Every vertex gets the
colour of its material's picture where it is.

Only what players can see is kept: the rock under the ground has outsides no one sees,
which from above would cover the caves. Players look from the places they reach (the caves'
pins, the walkable grids in `nav/`) and from every place over a floor they can see from
there (`visible_faces`).

Writes `3d/<id>.bin` for each area, with its colours (see `mesh3d.py`), and lists it in
`3d/index.json` with its water (`3d/<id>-water.bin`, which `sotf_caves.py` writes). Run
`sotf_3d.py` and `sotf_caves.py` first: they find the caves' bounds and water.

Usage:
    python -I tools/mapgen/sotf_underground.py --game "D:/SteamLibrary/steamapps/common/Sons Of The Forest" --out games/sons-of-the-forest
"""
from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
import tempfile
import time
from dataclasses import dataclass

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import mesh3d  # noqa: E402
from sotf import load_terrain  # noqa: E402
from sotf_3d import GROUPS  # noqa: E402
from sotf_caves import NONE as NAV_NONE  # noqa: E402
from sotf_scene import PLANT_FILES, PLANTS_CACHE, PLANTS_FILE, SKIPPED_OBJECTS, model_transforms, read_placements  # noqa: E402
from unity_world import Assets, Hierarchy, collect_renderers, read_material, read_mesh, read_texture_rgba  # noqa: E402

OVERLAY = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "apps", "overlay")
SIMPLIFIER = os.path.join(OVERLAY, "scripts", "simplify-mesh.ts")
CELLAR_SCENE = 11
SNOW_SCENE = 19


@dataclass(frozen=True)
class Detail:
    """How an area is simplified."""

    # How far a surface may move (metres).
    error: float
    # How much it counts to keep what players see apart from the rock they don't, against
    # moving a surface (see `simplify-mesh.ts`); 0: not at all. Else a triangle reaches from a
    # surface that's seen far into the unseen rock, and is kept whole: a shard over the floor.
    seen_weight: float = 0.0


# The caves and bunkers. A big cave from above is its walls, rocks and floors at a glance, a
# bunker its rooms and corridors: kept apart from the unseen rock, they'd take one and a half
# to two and a half times the space, and look the same.
LARGE = Detail(0.5)
# The snow caves and cellars are a room or two, seen close up: simplified less, and without
# shards, they keep their beams, ladders and the shape of their ice at a few dozen kilobytes.
SMALL = Detail(0.3, 1.0)


@dataclass(frozen=True)
class Area:
    id: str
    name: str
    scenes: tuple[int, ...]
    # Only these roots of its scenes; None: all of them. What's outside (the small bunkers'
    # `...External` roots hold their corridors) is left out by what players see.
    roots: str | None = None
    detail: Detail = LARGE


# The snow caves' letters in the game's scene aren't those of the map's pins, which name them
# from west to east.
AREAS = (
    *(Area(g.id, g.name, g.scenes) for g in GROUPS),
    Area("snow-cave-a", "Snow Cave A", (SNOW_SCENE,), r"^IceCaveA", SMALL),
    Area("snow-cave-b", "Snow Cave B", (SNOW_SCENE,), r"^IceCaveC", SMALL),
    Area("snow-cave-c", "Snow Cave C", (SNOW_SCENE,), r"^IceCaveB", SMALL),
    *(Area(f"cellar-{c.lower()}", f"Cellar {c}", (CELLAR_SCENE,), f"^Cellar{c}$", SMALL) for c in "ABCDEFHKLMNOPQ"),
)

# Left out, by name: what hangs from ceilings, and what's no surface of its own.
HANGING = re.compile(r"stalactite|sodastraw|icicle|spittle|gore|rope|hanging|chain|cable|wire", re.I)
SKIPPED_NAMES = re.compile("|".join(SKIPPED_OBJECTS) + r"|lightblocker|occluder|fog|volume", re.I)
# Materials that draw nothing but light, fog or slime, and what's drawn black behind the real
# walls: the rough hull around a bunker's rooms or a snow cave, and the boxes that keep
# daylight out of a bunker.
SKIPPED_MATERIALS = re.compile(r"invisible|shadow|occlu|fog|glow|lightray|spittle|caustic|water|decal|^cavecozy$|^pureblack", re.I)
# Things less long than this (metres) are left out.
MIN_SIZE = 1.5
# Placed pieces longer than this (metres) are the island's mountain and coastal cliffs, half
# buried, that caves run through; seen through the gaps between a cave's pieces, they'd
# lie over it. The longest cave piece is 28 m.
MAX_PLACED_SIZE = 40.0
# A placed piece belongs underground when its middle is this far below the ground (metres).
BELOW_GROUND = 1.0
# ...and, unless it's one of the caves' own (`Cave*`, whose mouths open to the surface), when
# less than this share of it is above the ground. The rocks, cliffs and plants of the surface
# that reach down to a cave are a fifth to a third out of the ground; a cave's pieces, none.
SURFACE_SHARE = 0.05
CAVE_PIECE = re.compile(r"^Cave")
# How far outside a cave's collision its pieces may reach (metres).
MARGIN = 6.0
# A picture's colour is taken from this small a copy of it: the 3D view shows a surface's tone,
# not its grain.
TEXTURE_SIZE = 16
# What's kept is what a player can see: from eyes this high over floors (surfaces facing up
# this much) with this much room up to a ceiling, one eye in each cube this wide (metres).
FLOOR_NORMAL_Y = 0.6
EYE_HEIGHT = 1.6
HEADROOM = 1.8
MAX_CEILING = 60.0
EYE_SPACING = 3.0
# A place players reach is on the floor under it, up to this far down (metres).
REACH = 3.0
# Each eye looks all around in six square views of this many pixels.
VIEW_SIZE = 256
VIEW_NEAR, VIEW_FAR = 0.05, 1000.0
# The most of an eye's view that may be empty for it to count as inside.
OPEN_VIEW = 0.25
# How much farther than the nearest surface a simplified one may be and still be the one
# seen there (metres): a few times the error areas are simplified by, for surfaces seen edge on.
SEEN_DEPTH = 1.0


@dataclass
class Piece:
    """A mesh in its model's own space, coloured per vertex."""

    positions: np.ndarray  # (n, 3) float32
    colors: np.ndarray  # (n, 3) uint8
    faces: np.ndarray  # (m, 3) int64

    @property
    def size(self) -> float:
        return float((self.positions.max(axis=0) - self.positions.min(axis=0)).max()) if len(self.positions) else 0.0


class Colors:
    """The colour of each vertex of a renderer's mesh, from its materials."""

    def __init__(self, assets: Assets):
        self.assets = assets
        self._textures: dict = {}

    def material(self, ref) -> tuple[np.ndarray | None, np.ndarray, tuple] | None:
        """(small picture or None, colour, tiling), or None when it isn't drawn here."""
        if ref is None:
            return None
        m = read_material(self.assets, ref)
        if m.transparent or m.alpha_clip is not None or SKIPPED_MATERIALS.search(m.name):
            return None
        picture = None
        if m.texture is not None:
            if m.texture not in self._textures:
                rgba = read_texture_rgba(self.assets, m.texture, TEXTURE_SIZE)
                self._textures[m.texture] = None if rgba is None else rgba[..., :3].astype(np.float32)
            picture = self._textures[m.texture]
        # Plants keep a placeholder pink there, fully transparent.
        color = np.array(m.color[:3] if m.color[3] > 0 else (1.0, 1.0, 1.0), np.float32)
        return picture, color, m.tiling, m.two_sided

    def paint(self, mesh, positions: np.ndarray, parts: slice, materials: list) -> list[Piece]:
        """Each submesh that's drawn as a piece of its own (`positions`: the mesh's, placed),
        coloured by its material. A submesh of a static batch uses a few of its vertices."""
        out = []
        for faces, ref in zip(mesh.submeshes[parts], materials):
            look = self.material(ref)
            if look is None or not len(faces):
                continue
            used, faces = np.unique(faces, return_inverse=True)
            faces = faces.reshape(-1, 3)
            picture, color, (su, sv, ou, ov), two_sided = look
            if two_sided:
                # Both sides are drawn: which one shows is up to what's seen (`visible_faces`).
                faces = np.concatenate([faces, faces[:, ::-1]])
            if picture is not None and mesh.uv is not None:
                u = np.mod(mesh.uv[used, 0] * su + ou, 1.0)
                v = np.mod(mesh.uv[used, 1] * sv + ov, 1.0)
                c = picture[(v * TEXTURE_SIZE).astype(int) % TEXTURE_SIZE, (u * TEXTURE_SIZE).astype(int) % TEXTURE_SIZE]
            elif picture is not None:
                c = np.broadcast_to(picture.mean(axis=(0, 1)), (len(used), 3))
            else:
                c = np.full((len(used), 3), 255.0, np.float32)
            out.append(Piece(positions[used], np.clip(c * color, 0, 255).astype(np.uint8), faces))
        return out


def renderer_pieces(scene: Hierarchy, colors: Colors, tid: int, root: np.ndarray | None = None) -> list[Piece]:
    """The drawn parts of the renderers below `tid` (coarsest level of detail), in the space
    `root` puts them in (world space by default)."""
    out = []
    for rd in collect_renderers(scene, tid, root=root, include_inactive=root is not None, coarsest=True):
        if SKIPPED_NAMES.search(rd.path.rsplit("/", 1)[-1]) or HANGING.search(rd.path):
            continue
        mesh = read_mesh(scene.assets, rd.mesh)
        if mesh is None:
            continue
        positions, _ = rd.geometry(mesh)
        pieces = colors.paint(mesh, positions, rd.parts, rd.materials)
        if np.linalg.det(rd.matrix[:3, :3]) < 0:
            pieces = [Piece(p.positions, p.colors, p.faces[:, ::-1]) for p in pieces]
        out += pieces
    return out


def merge(pieces: list[Piece]) -> Piece:
    used = [p for p in pieces if len(p.faces)]
    if not used:
        return Piece(np.zeros((0, 3), np.float32), np.zeros((0, 3), np.uint8), np.zeros((0, 3), np.int64))
    offsets = np.cumsum([0] + [len(p.positions) for p in used[:-1]])
    return Piece(np.concatenate([p.positions for p in used]).astype(np.float32), np.concatenate([p.colors for p in used]),
                 np.concatenate([p.faces + o for p, o in zip(used, offsets)]))


def weld(p: Piece, tolerance: float = 0.01) -> Piece:
    """Vertices at the same place as one, with their colours averaged: a model's seams and
    the edges where pieces meet are then one surface to the simplifier."""
    key = np.round(p.positions / tolerance).astype(np.int64)
    _, first, inverse = np.unique(key, axis=0, return_index=True, return_inverse=True)
    inverse = inverse.reshape(-1)
    counts = np.bincount(inverse)
    colors = np.stack([np.bincount(inverse, p.colors[:, i].astype(np.float64)) / counts for i in range(3)], axis=1)
    faces = inverse[p.faces]
    faces = faces[(faces[:, 0] != faces[:, 1]) & (faces[:, 1] != faces[:, 2]) & (faces[:, 0] != faces[:, 2])]
    return Piece(p.positions[first], np.round(colors).astype(np.uint8), faces)


def viewpoints(p: Piece, reached: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Where a player's eyes may be in an area, over floors with a ceiling above them and
    room to stand (one point per `EYE_SPACING` cube), and where they are: over the floors
    under places players reach (`reached`)."""
    tris = p.positions[p.faces]
    lo = tris.reshape(-1, 3).min(axis=0)
    hi = tris.reshape(-1, 3).max(axis=0)
    ox, oz = float(np.floor(lo[0])), float(np.floor(lo[2]))
    width, height = int(np.ceil(hi[0] - ox)) + 1, int(np.ceil(hi[2] - oz)) + 1
    cells, y, ny = mesh3d.column_hits(tris, ox, oz, 1.0, width, height)
    order = np.lexsort((y, cells))
    cells, y, ny = cells[order], y[order], ny[order]
    # Each floor's next surface up in the same cell, if it faces down.
    up = np.nonzero(ny >= FLOOR_NORMAL_Y)[0]
    if not len(up):
        return np.zeros((0, 3)), np.zeros((0, 3))
    nxt = np.minimum(up + 1, len(cells) - 1)
    # Surfaces within a few centimetres are one (where pieces overlap).
    while True:
        same = (nxt < len(cells) - 1) & (cells[nxt] == cells[up]) & (y[nxt] - y[up] < 0.05)
        if not same.any():
            break
        nxt[same] += 1
    roofed = (cells[nxt] == cells[up]) & (ny[nxt] < 0) & (y[nxt] - y[up] >= HEADROOM) & (y[nxt] - y[up] <= MAX_CEILING)

    def over(floors: np.ndarray) -> np.ndarray:
        return np.column_stack([ox + (cells[floors] % width) + 0.5, y[floors] + EYE_HEIGHT, oz + (cells[floors] // width) + 0.5])

    # The floor under each place reached, roofed or not (a table may be over it): the
    # highest in its cell up to `REACH` below it. Floors are in order of cell, then height
    # (well under 10 km).
    col, row = np.floor(reached[:, 0] - ox).astype(np.int64), np.floor(reached[:, 2] - oz).astype(np.int64)
    on_grid = (col >= 0) & (col < width) & (row >= 0) & (row < height)
    cell, top = row[on_grid] * width + col[on_grid], reached[on_grid, 1] + 0.5
    under = np.searchsorted(cells[up] * 1e4 + y[up], cell * 1e4 + top, "right") - 1
    ok = (under >= 0) & (cells[up][under] == cell) & (y[up][under] >= top - 0.5 - REACH)
    return spaced(over(up[roofed])), spaced(over(up[under[ok]]))


def spaced(points: np.ndarray) -> np.ndarray:
    """One of the points in each `EYE_SPACING` cube."""
    _, first = np.unique(np.floor(points / EYE_SPACING).astype(np.int64), axis=0, return_index=True)
    return points[first]


def visible_faces(truth: Piece, shown: Piece, eyes: np.ndarray, start: np.ndarray) -> tuple[np.ndarray, int]:
    """Which of `shown`'s triangles (a simplified `truth`) a player can see (front faces
    only, as the game draws them), and from how many eyes. Players look from the `start`
    eyes, and from every one of `eyes` they see from there, on and on: a room is seen
    into from its door, a cave's far end along it, while the pockets behind its walls
    (between a bunker's rooms and the rock around them, between buried rocks) are out of
    sight. What an eye sees is the nearest of `truth`'s surfaces in each direction; a
    triangle of `shown` is seen where it's that near, give or take `SEEN_DEPTH`. An eye
    that sees more than `OPEN_VIEW` of nothing is outside (the ground isn't in the mesh):
    what it sees is no one's view."""
    import moderngl

    ctx = moderngl.create_standalone_context(require=430)
    try:
        # A triangle's front is the side Unity's normals are on (b - a) x (c - a), which
        # OpenGL takes for counterclockwise. In Unity's left-handed axes, as they are, the
        # views are mirrored, which is no matter here.

        def mesh(prog, p: Piece):
            vbo = ctx.buffer(p.positions.astype("f4").tobytes())
            ibo = ctx.buffer(p.faces.astype("u4").tobytes())
            return ctx.vertex_array(prog, [(vbo, "3f", "position")], ibo, index_element_size=4)

        near_prog = ctx.program(vertex_shader=VISIBILITY_VERTEX, fragment_shader=NEAREST_FRAGMENT)
        seen_prog = ctx.program(vertex_shader=VISIBILITY_VERTEX, fragment_shader=SEEN_FRAGMENT)
        seen_prog["tolerance"].value = SEEN_DEPTH
        truth_vao, shown_vao = mesh(near_prog, truth), mesh(seen_prog, shown)
        size = (VIEW_SIZE, VIEW_SIZE)
        nearest = ctx.texture(size, 1, dtype="f4")
        ids = ctx.texture(size, 1, dtype="u4")
        near_fbo = ctx.framebuffer([nearest], ctx.depth_renderbuffer(size))
        seen_fbo = ctx.framebuffer([ids], ctx.depth_renderbuffer(size))
        ctx.enable(ctx.DEPTH_TEST | ctx.CULL_FACE)
        ctx.front_face = "ccw"
        nearest.use(0)
        seen_prog["nearest"].value = 0
        seen = np.zeros(len(shown.faces) + 1, bool)
        projection = _perspective(VIEW_NEAR, VIEW_FAR)
        eyes = np.concatenate([start, eyes])
        found = np.zeros(len(eyes), bool)
        found[:len(start)] = True
        todo = list(range(len(start)))
        looked = 0
        while todo:
            eye = eyes[todo.pop()]
            views, distances = [], []
            for forward, up in _CUBE_VIEWS:
                matrix = projection @ _look(eye, forward, up)
                clip = matrix.T.astype("f4").tobytes()
                for prog in (near_prog, seen_prog):
                    prog["clip"].write(clip)
                    prog["eye"].value = tuple(eye)
                near_fbo.use()
                near_fbo.clear(red=VIEW_FAR * 2, depth=1.0)
                truth_vao.render(moderngl.TRIANGLES)
                distances.append(np.frombuffer(nearest.read(), "<f4").reshape(size))
                seen_fbo.use()
                seen_fbo.clear(depth=1.0)
                shown_vao.render(moderngl.TRIANGLES)
                views.append(np.frombuffer(ids.read(), "<u4"))
            if np.mean([(d > VIEW_FAR).mean() for d in distances]) > OPEN_VIEW:
                continue
            looked += 1
            seen[np.concatenate(views)] = True
            # The eyes not found yet that are nearer than what's seen their way.
            rest = np.nonzero(~found)[0]
            for (forward, up), d in zip(_CUBE_VIEWS, distances):
                p = np.column_stack([eyes[rest], np.ones(len(rest))]) @ (projection @ _look(eye, forward, up)).T
                w = p[:, 3]
                ndc = p[:, :2] / np.where(w > 0, w, 1.0)[:, None]
                ahead = (w > 0) & (np.abs(ndc) < 1).all(axis=1)
                px = np.clip(((ndc + 1) / 2 * VIEW_SIZE).astype(np.int64), 0, VIEW_SIZE - 1)
                visible = ahead & (np.linalg.norm(eyes[rest] - eye, axis=1) < d[px[:, 1], px[:, 0]])
                found[rest[visible]] = True
                todo += rest[visible].tolist()
                rest = rest[~visible]
        return seen[1:], looked
    finally:
        ctx.release()


VISIBILITY_VERTEX = """
#version 430
uniform mat4 clip;
uniform vec3 eye;
in vec3 position;
out vec3 away;
void main() {
    away = position - eye;
    gl_Position = clip * vec4(position, 1.0);
}
"""
NEAREST_FRAGMENT = """
#version 430
in vec3 away;
out float distance;
void main() { distance = length(away); }
"""
SEEN_FRAGMENT = """
#version 430
uniform sampler2D nearest;
uniform float tolerance;
in vec3 away;
out uint id;
void main() {
    if (length(away) > texelFetch(nearest, ivec2(gl_FragCoord.xy), 0).r + tolerance) discard;
    id = uint(gl_PrimitiveID) + 1u;
}
"""
# The six faces of a cube around an eye: (looking along, up).
_CUBE_VIEWS = (((1, 0, 0), (0, 1, 0)), ((-1, 0, 0), (0, 1, 0)), ((0, 0, 1), (0, 1, 0)),
               ((0, 0, -1), (0, 1, 0)), ((0, 1, 0), (0, 0, 1)), ((0, -1, 0), (0, 0, 1)))


def _perspective(near: float, far: float) -> np.ndarray:
    """A square 90 degree view."""
    return np.array([[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, (far + near) / (near - far), 2 * far * near / (near - far)], [0, 0, -1, 0]], np.float64)


def _look(eye, forward, up) -> np.ndarray:
    f = np.asarray(forward, np.float64)
    s = np.cross(f, up)
    u = np.cross(s, f)
    m = np.eye(4)
    m[0, :3], m[1, :3], m[2, :3] = s, u, -f
    m[:3, 3] = -m[:3, :3] @ eye
    return m


def simplify(p: Piece, detail: Detail, seen: np.ndarray | None = None) -> Piece:
    """`p` simplified, keeping the line between the vertices `seen` and the others."""
    with tempfile.TemporaryDirectory() as tmp:
        src, dst = os.path.join(tmp, "in.bin"), os.path.join(tmp, "out.bin")
        with open(src, "wb") as f:
            f.write(np.array([len(p.positions), p.faces.size], "<u4").tobytes())
            f.write(p.positions.astype("<f4").tobytes())
            f.write(p.colors.tobytes() + bytes(-p.colors.size % 4))
            f.write(p.faces.astype("<u4").tobytes())
            if seen is not None:
                f.write(seen.astype(np.uint8).tobytes())
        subprocess.run(["bun", SIMPLIFIER, src, dst, str(detail.error), str(detail.seen_weight)], cwd=OVERLAY, check=True)
        with open(dst, "rb") as f:
            data = f.read()
    n, i = (int(v) for v in np.frombuffer(data, "<u4", 2))
    positions = np.frombuffer(data, "<f4", n * 3, 8).reshape(n, 3)
    colors = np.frombuffer(data, np.uint8, n * 3, 8 + n * 12).reshape(n, 3)
    faces = np.frombuffer(data, "<u4", i, 8 + n * 12 + (n * 3 + 3) // 4 * 4).reshape(-1, 3).astype(np.int64)
    return Piece(positions.copy(), colors.copy(), faces)


def load_with_externals(assets: Assets, data_dir: str, files) -> None:
    """Loads the game's files, and the files their meshes and materials are in (Unity's own,
    such as the cubes the bunkers' rooms are built of, are in `Resources/`)."""
    keys = assets.load(*[os.path.join(data_dir, f) for f in files])
    shared = sorted({e for key in keys for e in assets.externals(key)} - set(assets.files))
    paths = [os.path.join(d, f) for f in shared for d in (data_dir, os.path.join(data_dir, "Resources"))]
    assets.load(*[p for p in paths if os.path.exists(p)])


class Placed:
    """The island's placed pieces (rock, plants), with each kind's coarsest model."""

    def __init__(self, data_dir: str, colors_for):
        self.assets = Assets()
        load_with_externals(self.assets, data_dir, PLANT_FILES)
        objects = self.assets.objects[PLANTS_FILE]
        cache = next((o for o in objects.values() if o.type.name == "MonoBehaviour" and o.byte_size > 1 << 20 and o.peek_name() == PLANTS_CACHE), None)
        if cache is None:
            raise SystemExit(f"no {PLANTS_CACHE} in {PLANTS_FILE}")
        placed = read_placements(cache.get_raw_data())
        self.kinds, self.kind, self.matrix = placed.kinds, placed.kind, placed.matrix
        self.names = [objects[pid].peek_name() for pid in self.kinds]
        self.scene = Hierarchy(self.assets, PLANTS_FILE)
        self.colors = colors_for(self.assets)
        self._models: dict[int, Piece | None] = {}

    def model(self, k: int) -> Piece | None:
        """Kind `k`'s coarsest model, in the space its copies are placed from; None when
        nothing of it is drawn here."""
        if k not in self._models:
            self._models[k] = None
            name = self.names[k]
            if not HANGING.search(name):
                models = model_transforms(self.assets.obj((PLANTS_FILE, self.kinds[k])).get_raw_data(), name, self.scene)
                for transform in models[::-1]:
                    # A model is placed where its root goes, so only transforms below the root count.
                    world = self.scene.world(transform)
                    to_root = np.linalg.inv(world) if np.linalg.det(world[:3, :3]) else np.eye(4)
                    root = np.diag([*np.linalg.norm(self.scene.local(transform)[:3, :3], axis=0), 1.0])
                    piece = merge(renderer_pieces(self.scene, self.colors, transform, root @ to_root))
                    if len(piece.faces):
                        self._models[k] = piece
                        break
        return self._models[k]

    def copies(self, indices: np.ndarray, terrain: dict) -> list[Piece]:
        """The pieces at these places, big enough to show, no landforms and nothing of the
        surface's."""
        out = []
        for i in indices:
            model = self.model(int(self.kind[i]))
            if model is None:
                continue
            m = self.matrix[i].astype(np.float64)
            if not MIN_SIZE <= model.size * np.linalg.norm(m[:, :3], axis=0).max() <= MAX_PLACED_SIZE:
                continue
            positions, faces = mesh3d.transform(model.positions, model.faces, m)
            if of_the_surface(self.names[self.kind[i]], positions, terrain):
                continue
            out.append(Piece(positions, model.colors, faces))
        return out

    def centers(self, which: np.ndarray) -> np.ndarray:
        """Where the middle of each of these placed pieces' model is (NaN for kinds not
        drawn here)."""
        out = np.full((len(which), 3), np.nan, np.float32)
        kind = self.kind[which]
        for k in np.unique(kind):
            model = self.model(int(k))
            if model is None:
                continue
            sel = np.nonzero(kind == k)[0]
            mid = (model.positions.min(axis=0) + model.positions.max(axis=0)) / 2
            m = self.matrix[which[sel]]
            out[sel] = np.einsum("nij,j->ni", m[:, :, :3], mid) + m[:, :, 3]
        return out


def ground_height(terrain: dict, p: np.ndarray) -> np.ndarray:
    h = terrain["heights"]
    x0, _, z0 = terrain["origin"]
    r = np.clip(np.round((p[:, 2] - z0) / terrain["cell"]).astype(np.int64), 0, h.shape[0] - 1)
    c = np.clip(np.round((p[:, 0] - x0) / terrain["cell"]).astype(np.int64), 0, h.shape[1] - 1)
    return h[r, c]


def of_the_surface(name: str, positions: np.ndarray, terrain: dict) -> bool:
    """Whether a placed piece (`positions`: its vertices, placed) is one of the surface's that
    reaches down to a cave, not one of the cave's own."""
    return not CAVE_PIECE.search(name) and float((positions[:, 1] > ground_height(terrain, positions)).mean()) >= SURFACE_SHARE


def reached_places(out: str) -> np.ndarray:
    """Places players reach underground: the caves' pins, and the floors of the walkable grids
    the game's caves were scanned into (`nav/`)."""
    with open(os.path.join(out, "pins.json")) as f:
        pins = [p["position"] for p in json.load(f)["pins"] if p.get("layer") == "caves"]
    places = [np.array([[p["x"], p["y"], p["z"]] for p in pins]).reshape(-1, 3)]
    with open(os.path.join(out, "nav", "caves.json")) as f:
        grids = json.load(f)["caves"]
    for g in grids:
        floors = np.fromfile(os.path.join(out, "nav", g["file"]), "<i2").reshape(g["layers"], g["height"], g["width"])
        _, row, col = np.nonzero(floors != NAV_NONE)
        y = floors[floors != NAV_NONE] / 10.0
        places.append(np.column_stack([g["originX"] + (col + 0.5) * g["cell"], y, g["originZ"] + (row + 0.5) * g["cell"]]))
    return np.concatenate(places)


def area_roots(scene: Hierarchy, area: Area) -> list[int]:
    return [root for root in scene.roots() if not area.roots or re.search(area.roots, scene.nodes[root].name)]


def scene_pieces(scene: Hierarchy, colors: Colors, area: Area) -> list[Piece]:
    return [p for root in area_roots(scene, area) for p in renderer_pieces(scene, colors, root) if p.size >= MIN_SIZE]


def scene_bounds(scene: Hierarchy, area: Area) -> tuple[np.ndarray, np.ndarray] | None:
    """The box around all an area's renderers in a scene, drawn here or not (a snow cave's
    hull is around its rock)."""
    corners = []
    for root in area_roots(scene, area):
        for rd in collect_renderers(scene, root, coarsest=True):
            mesh = read_mesh(scene.assets, rd.mesh)
            if mesh is not None:
                positions, _ = rd.geometry(mesh)
                corners += [positions.min(axis=0), positions.max(axis=0)]
    return (np.min(corners, axis=0), np.max(corners, axis=0)) if corners else None


def listed_meshes(out: str) -> list[dict]:
    """The underground models `3d/index.json` lists."""
    path = os.path.join(out, "3d", "index.json")
    if not os.path.exists(path):
        return []
    with open(path) as f:
        return json.load(f)["maps"].get("surface", {}).get("meshes", [])


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--game", required=True, help="Sons Of The Forest install directory")
    ap.add_argument("--out", required=True, help="games/sons-of-the-forest directory")
    ap.add_argument("--only", nargs="*", help="area ids to build (for testing)")
    args = ap.parse_args()
    t0 = time.time()
    data_dir = os.path.join(args.game, "SonsOfTheForest_Data")
    with open(os.path.join(args.out, "build", "groups.json")) as f:
        bounds = json.load(f)
    areas = [a for a in AREAS if not args.only or a.id in args.only]

    placed = Placed(data_dir, Colors)
    terrain = load_terrain(data_dir)
    # Those placed from under the ground, then those of them whose middle is too.
    pivots = placed.matrix[:, :, 3]
    candidates = np.nonzero(ground_height(terrain, pivots) - pivots[:, 1] > 0)[0]
    centers = placed.centers(candidates)
    under = ground_height(terrain, np.nan_to_num(centers)) - centers[:, 1] > BELOW_GROUND
    print(f"{int(under.sum())} placed pieces under the ground ({time.time() - t0:.0f}s)")
    taken = np.zeros(len(centers), bool)
    reached = reached_places(args.out)

    scenes = Assets()
    load_with_externals(scenes, data_dir, [f"level{s}" for s in sorted({s for a in areas for s in a.scenes})])
    colors = Colors(scenes)
    hierarchies = {}
    mesh_dir = os.path.join(args.out, "3d")
    entries = []
    # Smallest first: where bounds overlap (a bunker in a big cave's box), the piece is the
    # smaller one's.
    def volume(area: Area) -> float:
        b = bounds.get(area.id)
        return float(np.prod(np.subtract(b["max"], b["min"]))) if b else 0.0

    for area in sorted(areas, key=volume):
        pieces = []
        for s in area.scenes:
            key = f"level{s}"
            if key not in hierarchies:
                hierarchies[key] = Hierarchy(scenes, key)
            pieces += scene_pieces(hierarchies[key], colors, area)
        boxes = [] if area.id in bounds else [b for s in area.scenes if (b := scene_bounds(hierarchies[f"level{s}"], area))]
        if area.id in bounds:
            lo, hi = np.array(bounds[area.id]["min"]) - MARGIN, np.array(bounds[area.id]["max"]) + MARGIN
        elif boxes:
            lo, hi = np.min([b[0] for b in boxes], axis=0) - MARGIN, np.max([b[1] for b in boxes], axis=0) + MARGIN
        else:
            print(f"{area.id}: nothing found, skipped")
            continue
        inside = under & ~taken & ((centers >= lo) & (centers <= hi)).all(axis=1)
        taken |= inside
        pieces += placed.copies(candidates[inside], terrain)
        whole = weld(merge(pieces))
        near = reached[((reached >= lo) & (reached <= hi)).all(axis=1)]
        eyes, start = viewpoints(whole, near)
        if not len(start):
            print(f"{area.id}: nothing found, skipped")
            continue
        # Simplified whole, then cut to what can be seen: cut first, the simplifier would
        # have to keep every edge the cut leaves. It may be told what's seen at full detail
        # (see `Detail`), to keep the line between that and the rest instead.
        marked = None
        if area.detail.seen_weight:
            seen, _ = visible_faces(whole, whole, eyes, start)
            marked = np.zeros(len(whole.positions), bool)
            marked[whole.faces[seen]] = True
        simple = simplify(whole, area.detail, marked)
        seen, looked = visible_faces(whole, simple, eyes, start)
        print(f"  {area.id}: {looked} eyes of {len(start)} + {len(eyes)} see {int(seen.sum())} of {len(seen)} triangles ({time.time() - t0:.0f}s)")
        if not seen.any():
            print(f"{area.id}: nothing seen, skipped")
            continue
        simple = Piece(simple.positions, simple.colors, simple.faces[seen])
        file = f"{area.id}.bin"
        entry = {"id": area.id, "name": area.name, "file": f"3d/{file}",
                 **mesh3d.write_mesh(os.path.join(mesh_dir, file), simple.positions, simple.faces, simple.colors)}
        if os.path.exists(os.path.join(mesh_dir, water := f"{area.id}-water.bin")):
            entry["water"] = f"3d/{water}"
        entries.append(entry)
        print(f"{area.id}: {int(inside.sum())} placed pieces, {len(whole.faces)} -> {len(simple.faces)} triangles, "
              f"{os.path.getsize(os.path.join(mesh_dir, file)) // 1024} KB ({time.time() - t0:.0f}s)")

    order = [a.id for a in AREAS]
    known = listed_meshes(args.out)
    if args.only:
        entries += [e for e in known if e["id"] not in args.only]
    else:
        # Models of areas there are no more of.
        for e in known:
            if e["file"] not in {n["file"] for n in entries} and os.path.exists(path := os.path.join(args.out, e["file"])):
                os.remove(path)
    entries.sort(key=lambda e: order.index(e["id"]) if e["id"] in order else len(order))
    mesh3d.update_index(args.out, "surface", meshes=entries)
    print(f"done in {time.time() - t0:.0f}s")


if __name__ == "__main__":
    main()
