"""The Long Dark's regions and transition zones drawn from above, from their own scenes.

A region is a scene set (`tld_game.SceneSet`): its terrain, painted with the game's own
ground textures as its splat maps blend them, and every mesh on it with its own textures:
trees, rocks, buildings, roads, bridges, the ice of lakes and rivers. They're drawn on the
GPU (`topdown.py`) in the scene's own coordinates, lit and shaded as from the atlas's
north-west whichever way the scene is turned on it, then turned onto the atlas by
`tld_island.py`.

The game's shaders are its own (`Shader Forge/TLD_*`, `_LongDark/*`): what's cut out or see
through is told by their names here, not by the material's settings.
"""
from __future__ import annotations

import math
import os
import sys
from dataclasses import dataclass, replace
from typing import Callable

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from models3d import Models  # noqa: E402
from topdown import SUN, SHADOW_REACH, TopDownRenderer  # noqa: E402
from unity_world import Assets, Hierarchy, MeshData, _props, collect_renderers, read_material, read_mesh, read_texture_rgba, trs_matrix  # noqa: E402

TEXTURE_SIZE = 256
GROUND_TEXTURE = 512
UNITY_MAX_HEIGHT = 32766.0
# Scene parts that aren't drawn: wildlife spawn markers, effects, lighting.
SKIPPED_PARTS = ("_WILDLIFE", "_VFX", "_Light")
# Shaders by part of their name: what's not drawn (glass, water falling, the sky, effects),
# and what cuts its texture's alpha out (leaves, branches, fences, grass).
SEE_THROUGH = ("Transparent", "Waterfall", "Particles", "Cloud", "Sky", "Liquid", "Glass", "Additive", "FX/", "Fog", "Decal", "Projector")
# Shaders whose colour is in a texture of another name than `_MainTex`: the open sea's is
# its dark water (the ice along the shore is the terrain's own).
COLOUR_SLOTS = (("TLD_WaterOcean", "_Oceanwater"),)
# Shaders of open water (the sea, rivers): drawn from above like the rest, but in the 3D view
# as see-through surfaces at their height (`Collector.water`) rather than as models.
WATER = ("TLD_WaterOcean", "TLD_FlowingWater", "TLD_StandardWater")
CUT_OUT = ("Cutout", "Tree", "Waving", "Leaf", "Branch", "Foliage", "Grass")
CLIP = 0.45
# Materials by part of their name that aren't drawn: black cards that hide what's behind
# doors and windows, and markers only the editor shows.
HIDDEN_MATERIALS = ("GLB_Black", "Default-Material", "Invisible", "Collision", "Trigger", "Occluder", "Shadow")
# Objects by part of their path that aren't drawn: the gear and props the player picks up
# are too small to see and only some games have them there.
HIDDEN_OBJECTS = ("/Gear/", "GEAR_", "Audio", "Trigger", "Collision", "NavMesh", "Occlu", "Cull", "_Fx", "FX_")
# Metres around the terrain still drawn: what's beyond is the backdrop of far mountains.
BEYOND = 0.0
SMALLEST_MODEL = 2.0  # metres; what's smaller stays painted on the 3D view's ground


def skipped(part: str) -> bool:
    """Whether a scene part isn't drawn (`SKIPPED_PARTS`)."""
    return any(part.removesuffix(".unity").endswith(s) for s in SKIPPED_PARTS)


def scene_sun(rotation: float) -> tuple[float, float, float]:
    """The sun in a scene's own axes, for a scene turned by `rotation` degrees (counter-clockwise
    seen from above) on the atlas: the atlas is lit from its north-west."""
    t = math.radians(-rotation)
    c, s = math.cos(t), math.sin(t)
    x, y, z = SUN
    return (x * c - z * s, y, x * s + z * c)


@dataclass
class Ground:
    """A terrain: heights every `cell` metres (east, north) from `origin` (row 0 at the south).
    The game's lakes, rivers and sea ice are longer one way than the other. `holes`: false
    where it has a hole, a cell between its samples each; None without any."""

    heights: np.ndarray
    origin: tuple[float, float]
    cell: tuple[float, float]
    holes: np.ndarray | None = None

    @property
    def rect(self) -> tuple[float, float, float, float]:
        n = self.heights.shape[0] - 1
        return (self.origin[0], self.origin[1], self.origin[0] + n * self.cell[0], self.origin[1] + n * self.cell[1])


@dataclass(frozen=True)
class Snowy:
    """A material that turns to snow where a face looks up (`Custom/SnowShader01_WithTex`):
    snow where the face's normal . `direction` (world) >= `threshold`."""

    snow: tuple  # the material of the snow, as `Material` gives them
    direction: tuple[float, float, float]
    threshold: float


def _rgb(c: dict) -> np.ndarray:
    return np.array([c["r"], c["g"], c["b"]], np.float32)


def water_colour(rgba: np.ndarray | None, tint) -> tuple[float, float, float]:
    """The colour (0..1) a water surface shows from afar: its texture's average, tinted."""
    mean = rgba[..., :3].reshape(-1, 3).mean(axis=0) / 255.0 if rgba is not None else np.full(3, 0.5)
    return tuple(float(v) for v in np.clip(mean * np.asarray(tint[:3], np.float64), 0, 1))


class Textures:
    """The textures of every scene's models, for the 3D view: each scene has its own renderer,
    with its own texture layers, and the view one list of them."""

    def __init__(self):
        self.index: dict = {}
        self.layers: list[np.ndarray] = []

    def add(self, key, rgba: np.ndarray) -> int:
        if key not in self.index:
            self.index[key] = len(self.layers)
            self.layers.append(rgba)
        return self.index[key]


class Material:
    """How the map draws a material: texture layer, tint, alpha clip, tiling and whether only
    its front is drawn, or a `Snowy` pair of them; None: not at all.

    The colour is what the game's shader makes of its textures and colours, read from the
    properties it has: `_MainTex` times `_Color`, and baked into a texture of its own,
    the tree shader's `_LayoutTex` (where `_LeafColor` rather than `_BarkColor` tints it) and
    the tinted shader's `_TintMask` (`_TintColorR`, `G` and `B` on its channels). The
    shaders' fine detail textures (`_DetailOverlay`) and lighting boosts are left out: from
    above they're a faint grain at most."""

    def __init__(self, assets: Assets, renderer: TopDownRenderer, models: Models | None):
        self.assets, self.r, self.models = assets, renderer, models
        self.known: dict = {}
        self.keys: dict[int, object] = {}  # each texture layer's key
        # The looks of water: whether it's the sea or a river, and its colour (0..1).
        self.water: dict[tuple, tuple[str, tuple[float, float, float]]] = {}

    def _layer(self, key, rgba: np.ndarray | None) -> int:
        layer = self.r.texture_layer(key, rgba)
        if layer >= 0:
            self.keys[layer] = key
        return layer

    def __call__(self, ref):
        if ref is None:
            return None
        if ref not in self.known:
            self.known[ref] = self._read(ref)
        return self.known[ref]

    def _texture(self, owner: str, entry: dict | None) -> np.ndarray | None:
        ref = self.assets.resolve(owner, entry["m_Texture"]) if entry else None
        return read_texture_rgba(self.assets, ref, self.r.tex_size) if ref else None

    def _read(self, ref):
        try:
            m = read_material(self.assets, ref)
        except Exception:
            return None
        if any(s in m.shader for s in SEE_THROUGH) or any(s in m.name for s in HIDDEN_MATERIALS):
            return None
        props = self.assets.tt(ref).get("m_SavedProperties", {})
        textures, colors, floats = _props(props.get("m_TexEnvs")), _props(props.get("m_Colors")), _props(props.get("m_Floats"))
        slot = next((name for shader, name in COLOUR_SLOTS if shader in m.shader), None)
        if m.texture is None and slot in textures:
            entry = textures[slot]
            texture = self.assets.resolve(ref[0], entry["m_Texture"])
            if texture:
                m = replace(m, texture=texture, tiling=(entry["m_Scale"]["x"], entry["m_Scale"]["y"], entry["m_Offset"]["x"], entry["m_Offset"]["y"]))
        clip = CLIP if any(s in m.shader for s in CUT_OUT) or "Cutout" in m.name else None
        layer = -1
        if m.texture:
            rgba = read_texture_rgba(self.assets, m.texture, self.r.tex_size)
            if rgba is not None and clip and rgba[..., 3].min() >= 250:
                clip = None  # a bark or rock shader of the same family: nothing to cut
            key: object = m.texture
            baked = self._bake(ref[0], rgba, textures, colors) if rgba is not None else None
            if baked is not None:
                rgba, key = baked, ("baked", ref)
            layer = self._layer(key, rgba)
        look = (layer, m.color, clip, m.tiling, not m.two_sided)
        if any(s in m.shader for s in WATER):
            # The ocean shader colours its water with `_Waterlowercolour`; its `_Color` is white.
            lower = colors.get("_Waterlowercolour")
            tint = (*_rgb(lower), 1.0) if "WaterOcean" in m.shader and lower else m.color
            self.water[look] = ("sea" if "WaterOcean" in m.shader else "river", water_colour(rgba if m.texture else None, tint))
        if "SnowShader" in m.shader and "_SnowTex" in textures:
            snow = self._texture(ref[0], textures["_SnowTex"])
            tint = colors.get("_SnowColor")
            layer = self._layer(("snow", ref), snow) if snow is not None else -1
            direction = colors.get("_SnowDirection", {"r": 0.0, "g": 1.0, "b": 0.0})
            # The shader's test: snow where dot(normal, direction) >= lerp(1, -1, _Snow).
            threshold = 1.0 - 2.0 * floats.get("_Snow", 0.0)
            entry = textures["_SnowTex"]
            tiling = (entry["m_Scale"]["x"], entry["m_Scale"]["y"], entry["m_Offset"]["x"], entry["m_Offset"]["y"])
            snow_look = (layer, (*_rgb(tint), 1.0) if tint else (1.0, 1.0, 1.0, 1.0), None, tiling, look[4])
            return Snowy(snow_look, tuple(float(v) for v in _rgb(direction)), threshold), look
        return look

    def _bake(self, owner: str, rgba: np.ndarray, textures: dict, colors: dict) -> np.ndarray | None:
        """The colour texture with what the tree and tinted shaders do to it, or None if
        they don't."""
        if "_LayoutTex" in textures and "_LeafColor" in colors:
            layout = self._texture(owner, textures["_LayoutTex"])
            if layout is None:
                return None
            leaf = layout[..., :1].astype(np.float32) / 255.0
            tint = _rgb(colors.get("_BarkColor", {"r": 1.0, "g": 1.0, "b": 1.0})) * (1.0 - leaf) + _rgb(colors["_LeafColor"]) * leaf
        elif "_TintMask" in textures and "_TintColorR" in colors:
            mask = self._texture(owner, textures["_TintMask"])
            if mask is None:
                return None
            weights = mask[..., :3].astype(np.float32) / 255.0
            tint = np.ones(rgba.shape[:2] + (3,), np.float32)
            for c, name in enumerate(("_TintColorR", "_TintColorG", "_TintColorB")):
                tint += weights[..., c:c + 1] * (_rgb(colors.get(name, {"r": 1.0, "g": 1.0, "b": 1.0})) - 1.0)
        else:
            return None
        out = rgba.copy()
        out[..., :3] = np.clip(rgba[..., :3] * tint, 0, 255).astype(np.uint8)
        return out


class Collector:
    """Puts a scene's meshes on the renderer, and those big enough to stand in the 3D view
    into `models` (their textures in `textures`), placed by `place` (scene to atlas): those
    that stand where `where` says, if it says, asked with points across the model's
    footprint (`footprint`), and that aren't `in_the_way`, asked with those and a call for
    the model's triangles on the atlas ([n, 3, 3] east, up, north); the rest of an object in
    the way, its snow or its rock, goes with it. The water's surfaces go to `water` instead,
    on the atlas: triangles as those, "sea" or "river", and their colour."""

    def __init__(self, assets: Assets, renderer: TopDownRenderer, models: Models | None, place: np.ndarray, rect,
                 textures: Textures | None = None, where: Callable[[np.ndarray], bool] | None = None,
                 in_the_way: Callable[[np.ndarray, Callable[[], np.ndarray]], bool] | None = None):
        self.assets, self.r, self.models, self.place = assets, renderer, models, place
        self.textures, self.where, self.in_the_way = textures or Textures(), where, in_the_way
        self.material = Material(assets, renderer, models)
        self.rect = rect
        self.meshes: dict = {}
        self.parts: dict = {}
        self.triangles = 0
        self.water: list[tuple[np.ndarray, str, tuple[float, float, float]]] = []

    def add(self, renderers) -> None:
        x0, z0, x1, z1 = self.rect
        standing: list[tuple] = []  # `Models.add`'s arguments
        out: list[np.ndarray] = []  # where the objects in the way are
        for rd in renderers:
            if any(s in rd.path for s in HIDDEN_OBJECTS):
                continue
            if rd.mesh not in self.meshes:
                try:
                    self.meshes[rd.mesh] = read_mesh(self.assets, rd.mesh)
                except Exception:
                    self.meshes[rd.mesh] = None
            md = self.meshes[rd.mesh]
            if md is None:
                continue
            matrix = np.asarray(rd.matrix, np.float32)
            looks = [self.material(rd.materials[min(i, len(rd.materials) - 1)] if rd.materials else None) for i in range(len(md.submeshes[rd.parts]))]
            # Where snow lies depends on which way the copy is turned: that much is in the key.
            up = tuple(_snow_side(matrix, look[0].direction) for look in looks if isinstance(look, tuple) and isinstance(look[0], Snowy))
            key = (rd.mesh, rd.parts.start, rd.parts.stop, tuple(rd.materials), up)
            if key not in self.parts:
                self.parts[key] = self._parts(md, rd, looks, up)
            parts, low, high, md = self.parts[key]
            if not parts:
                continue
            # Whatever lies wholly outside the terrain is the backdrop.
            corners = np.array([[x, y, z, 1.0] for x in (low[0], high[0]) for y in (low[1], high[1]) for z in (low[2], high[2])]) @ matrix.T
            if corners[:, 0].max() < x0 - BEYOND or corners[:, 0].min() > x1 + BEYOND or corners[:, 2].max() < z0 - BEYOND or corners[:, 2].min() > z1 + BEYOND:
                continue
            pos, _ = rd.geometry(md)
            stands = self.models is not None and bool(self.models.standing(low, high, matrix[None, :3])[0])
            water = self.material.water
            for tri, look in parts:
                layer, tint, clip, (sx, sy, ox, oy), _ = look
                uv = md.uv * np.array([sx, sy], np.float32) + np.array([ox, oy], np.float32) if md.uv is not None else None
                # The 3D view's ground is what's under the water.
                self.r.add(pos, uv, tri, layer, tint, clip, stands or look in water)
                self.triangles += len(tri)
                if look in water and self.models is not None:
                    self.water.append((self._on_atlas(pos)[tri], *water[look]))
            solid = [(tri, look) for tri, look in parts if look not in water]
            if stands and solid:
                placed = self.place @ matrix
                across = footprint(placed, low, high)
                if self.where is not None and not self.where(across):
                    continue
                if self.in_the_way is not None and self.in_the_way(across, lambda pos=pos, solid=solid: self._on_atlas(pos)[np.concatenate([tri for tri, _ in solid])]):
                    out.append(placed[:3, 3])
                standing.append((key, placed[None, :3], lambda md=md, solid=solid: (md.positions, md.uv, [(tri, self._model_material(mat)) for tri, mat in solid])))
        for key, matrices, geometry in standing:
            if not any(np.abs(matrices[0, :, 3] - at).max() < SAME_OBJECT for at in out):
                self.models.add(key, matrices, geometry)

    def _on_atlas(self, positions: np.ndarray) -> np.ndarray:
        return positions.astype(np.float64) @ self.place[:3, :3].T + self.place[:3, 3]

    def _model_material(self, mat) -> int:
        layer = mat[0]
        if layer >= 0:
            layer = self.textures.add(self.material.keys[layer], self.r.layers[layer])
        return self.models.material(layer, *mat[1:])

    def _parts(self, md, rd, looks, up):
        """The submeshes' triangles with their looks, the bounds of the vertices they use and
        the mesh they index: `md`, or a copy with the vertices that snow's edges add."""
        parts = []
        sides = iter(up)
        mesh = md
        for tri, mat in zip(md.submeshes[rd.parts], looks):
            if mat is None or not len(tri):
                continue
            if isinstance(mat[0], Snowy):
                snowy, mat = mat
                mesh, white, bare = split_snow(mesh, tri, np.asarray(next(sides), np.float32), snowy.threshold)
                if len(white):
                    parts.append((white, snowy.snow))
                tri = bare
                if not len(tri):
                    continue
            parts.append((tri, mat))
        used = mesh.positions[np.unique(np.concatenate([tri.reshape(-1) for tri, _ in parts]))] if parts else np.zeros((1, 3))
        return parts, used.min(axis=0), used.max(axis=0), mesh


def vertex_normals(positions: np.ndarray, triangles: np.ndarray) -> np.ndarray:
    """Smooth normals for a mesh that has none: the area-weighted normals of the faces
    around each point, shared by the vertices that sit at that point (a mesh splits its
    vertices where its texture does)."""
    p = positions.astype(np.float64)
    face = np.cross(p[triangles[:, 1]] - p[triangles[:, 0]], p[triangles[:, 2]] - p[triangles[:, 0]])
    _, point = np.unique(np.round(p, 4), axis=0, return_inverse=True)
    point = point.reshape(-1)
    total = np.zeros((point.max() + 1, 3))
    for corner in range(3):
        np.add.at(total, point[triangles[:, corner]], face)
    normals = total[point]
    return (normals / np.maximum(np.linalg.norm(normals, axis=1, keepdims=True), 1e-12)).astype(np.float32)


def split_snow(mesh: MeshData, triangles: np.ndarray, side: np.ndarray, threshold: float) -> tuple[MeshData, np.ndarray, np.ndarray]:
    """A snow shader's triangles split into those under snow and those bare.

    The shader decides per pixel, with the normal smoothed between the vertices': snow where
    normal . `side` >= `threshold`. So the line between snow and rock runs across faces, where
    that value, taken at the vertices and blended across a face, crosses the threshold, and
    the faces it crosses are cut along it. Deciding per face instead leaves a faceted
    patchwork of white and dark on smooth rock. Returns the mesh (a copy with the points
    the cuts add, if any), the white triangles and the bare ones."""
    normals = mesh.normals if mesh.normals is not None and len(mesh.normals) == len(mesh.positions) else None
    if normals is None:
        normals = vertex_normals(mesh.positions, triangles)
    unit = normals / np.maximum(np.linalg.norm(normals, axis=1, keepdims=True), 1e-12)
    value = unit @ side - threshold
    signs = value[triangles] >= 0
    count = signs.sum(axis=1)
    white, bare = [triangles[count == 3]], [triangles[count == 0]]
    cut = triangles[(count == 1) | (count == 2)]
    if not len(cut):
        return mesh, np.concatenate(white), np.concatenate(bare)
    cut_signs = signs[(count == 1) | (count == 2)]
    # Turn each cut face (keeping its winding) so the vertex alone on its side comes first.
    alone = np.where(cut_signs.sum(axis=1) == 1, np.argmax(cut_signs, axis=1), np.argmin(cut_signs, axis=1))
    order = (alone[:, None] + np.arange(3)) % 3
    a, b, c = (np.take_along_axis(cut, order, axis=1)[:, i] for i in range(3))
    # Where the value crosses zero on the edges a-b and a-c: the new points.
    ta = value[a] / np.where(value[a] == value[b], 1.0, value[a] - value[b])
    tc = value[a] / np.where(value[a] == value[c], 1.0, value[a] - value[c])
    ta, tc = np.clip(ta, 0, 1)[:, None], np.clip(tc, 0, 1)[:, None]

    def between(array: np.ndarray | None) -> np.ndarray | None:
        if array is None:
            return None
        return np.concatenate([array, array[a] + ta * (array[b] - array[a]), array[a] + tc * (array[c] - array[a])]).astype(array.dtype)

    n, k = len(mesh.positions), len(cut)
    ab, ac = np.arange(n, n + k, dtype=np.uint32), np.arange(n + k, n + 2 * k, dtype=np.uint32)
    tip = np.stack([a, ab, ac], axis=1).astype(np.uint32)
    rest = np.concatenate([np.stack([ab, b, c], axis=1), np.stack([ab, c, ac], axis=1)]).astype(np.uint32)
    lone_white = value[a] >= 0
    white += [tip[lone_white], rest[np.tile(~lone_white, 2)]]
    bare += [tip[~lone_white], rest[np.tile(lone_white, 2)]]
    out = MeshData(between(mesh.positions), between(mesh.uv), mesh.submeshes, between(normals))
    return out, np.concatenate(white).astype(np.uint32), np.concatenate(bare).astype(np.uint32)


FOOTPRINT_STEPS = 5  # points across a model's footprint each way
# The meshes of one object, a cliff's rock and the snow on it, have their origins within this
# of each other (metres).
SAME_OBJECT = 0.5


def footprint(matrix: np.ndarray, low: np.ndarray, high: np.ndarray) -> np.ndarray:
    """Points evenly across a model's bounds (`low`, `high`, its own axes) at their middle
    height, where `matrix` puts them: [n, 2] east (x) and north (z)."""
    steps = np.linspace(0.0, 1.0, FOOTPRINT_STEPS)
    x, z = np.meshgrid(low[0] + steps * (high[0] - low[0]), low[2] + steps * (high[2] - low[2]))
    own = np.stack([x.ravel(), np.full(x.size, (low[1] + high[1]) / 2), z.ravel(), np.ones(x.size)], axis=1)
    return (own @ np.asarray(matrix, np.float64).T)[:, [0, 2]]


def _snow_side(matrix: np.ndarray, direction: tuple[float, float, float]) -> tuple[float, ...]:
    """A snow shader's world `direction` in a copy's own axes, rounded so copies turned only
    about the vertical share it: dot(world normal, d) is dot(own normal, M^-1 d) up to its
    length, which is kept."""
    d = np.asarray(direction, np.float64)
    own = np.linalg.solve(matrix[:3, :3].astype(np.float64), d)
    own *= np.linalg.norm(d) / max(np.linalg.norm(own), 1e-12)
    return tuple(round(float(v), 1) for v in own)


def terrains(assets: Assets, scenes: list[Hierarchy]) -> list[tuple[Hierarchy, int, dict, dict]]:
    """Every terrain switched on in the scenes: (hierarchy, transform, Terrain, TerrainData)."""
    out = []
    for h in scenes:
        for tid in h.nodes:
            t = h.component(tid, "Terrain")
            if t and h.active_in_hierarchy(tid) and t.get("m_Enabled", 1):
                ref = assets.resolve(h.key, t["m_TerrainData"])
                if ref:
                    out.append((h, tid, t, assets.tt(ref) | {"_ref": ref}))
    return out


def ground_of(h: Hierarchy, tid: int, td: dict) -> Ground:
    hm = td["m_Heightmap"]
    res, scale = hm["m_Resolution"], hm["m_Scale"]
    origin = h.world(tid)[:3, 3]
    heights = origin[1] + np.asarray(hm["m_Heights"], np.float32).reshape(res, res) / UNITY_MAX_HEIGHT * scale["y"]
    found = hm.get("m_Holes") or b""
    holes = np.frombuffer(found, np.uint8) if isinstance(found, (bytes, bytearray)) else np.asarray(found, np.uint8)
    solid = holes.reshape(res - 1, res - 1) > 0 if holes.size and not holes.all() else None
    return Ground(heights, (float(origin[0]), float(origin[2])), (float(scale["x"]), float(scale["z"])), solid)


def ground_textures(assets: Assets, td: dict) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """A terrain's splat maps as `TopDownRenderer.add_ground` takes them ([maps, side, side, 4],
    row 0 south), its layers' textures ([k, side, side, 3]) and colours, and how many metres
    each texture spans."""
    owner = td["_ref"][0]
    splat = td["m_SplatDatabase"]
    maps = []
    for pptr in splat["m_AlphaTextures"]:
        ref = assets.resolve(owner, pptr)
        image = assets.obj(ref).read().image.convert("RGBA")
        maps.append(np.asarray(image, np.uint8)[::-1])
    textures, sizes = [], []
    for pptr in splat["m_TerrainLayers"]:
        found = assets.deref(owner, pptr)
        rgba = None
        if found:
            (file, _), layer = found
            tex = assets.resolve(file, layer["m_DiffuseTexture"])
            rgba = read_texture_rgba(assets, tex, GROUND_TEXTURE) if tex else None
        sizes.append(layer["m_TileSize"]["x"] if found else 10.0)
        textures.append(rgba[..., :3] if rgba is not None else np.full((GROUND_TEXTURE, GROUND_TEXTURE, 3), 200, np.uint8))
    k = len(textures)
    weights = np.stack(maps)[: math.ceil(k / 4)]
    return weights, np.stack(textures), np.ones((k, 3), np.float32), np.asarray(sizes, np.float32)


def add_trees(assets: Assets, owner: str, td: dict, origin, collector: Collector) -> None:
    """A terrain's own trees (most of the game's are placed as meshes)."""
    dd = td["m_DetailDatabase"]
    hm = td["m_Heightmap"]
    res, scale = hm["m_Resolution"], hm["m_Scale"]
    size = ((res - 1) * scale["x"], scale["y"], (res - 1) * scale["z"])
    prototypes = []
    hierarchies: dict[str, Hierarchy] = {}
    for p in dd["m_TreePrototypes"]:
        ref = assets.resolve(owner, p["prefab"])
        if not ref:
            prototypes.append(None)
            continue
        if ref[0] not in hierarchies:
            hierarchies[ref[0]] = Hierarchy(assets, ref[0])
        h = hierarchies[ref[0]]
        prototypes.append(collect_renderers(h, h.by_go[ref[1]], root=np.eye(4), shadow_casters=False))
    for t in dd["m_TreeInstances"]:
        proto = prototypes[t["index"]] if t["index"] < len(prototypes) else None
        if not proto:
            continue
        p = t["position"]
        at = (origin[0] + p["x"] * size[0], origin[1] + p["y"] * size[1], origin[2] + p["z"] * size[2])
        rot = t.get("rotation", 0.0)
        m = trs_matrix(at, (0.0, math.sin(rot / 2), 0.0, math.cos(rot / 2)), (t["widthScale"], t["heightScale"], t["widthScale"]))
        collector.add([replace(rd, matrix=m @ rd.matrix) for rd in proto])


def place_matrix(rotation: float, offset: tuple[float, float], lift: float = 0.0) -> np.ndarray:
    """Scene to atlas, as a 4x4 matrix: turned counter-clockwise seen from above, then moved,
    and raised by `lift`."""
    t = math.radians(rotation)
    c, s = math.cos(t), math.sin(t)
    return np.array([[c, 0, -s, offset[0]], [0, 1, 0, lift], [s, 0, c, offset[1]], [0, 0, 0, 1]], np.float32)


def sea_level(assets: Assets, parts: list[str]) -> float | None:
    """How high a scene set's sea is in its own coordinates (the median of its triangles'
    heights, as `tld.Water` takes it), or None if it has none: only the ocean shader's meshes
    are read."""
    shaders: dict = {}

    def ocean(ref) -> bool:
        if ref not in shaders:
            try:
                shaders[ref] = "WaterOcean" in read_material(assets, ref).shader
            except Exception:
                shaders[ref] = False
        return ref is not None and shaders[ref]

    heights = []
    for p in parts:
        if skipped(p):
            continue
        h = Hierarchy(assets, assets.asset(p))
        for root in h.roots():
            for rd in collect_renderers(h, root, shadow_casters=False):
                if any(s in rd.path for s in HIDDEN_OBJECTS) or not any(ocean(m) for m in rd.materials):
                    continue
                try:
                    md = read_mesh(assets, rd.mesh)
                except Exception:
                    continue
                pos, submeshes = rd.geometry(md)
                for i, tri in enumerate(submeshes):
                    if len(tri) and ocean(rd.materials[min(i, len(rd.materials) - 1)]):
                        heights.append(pos[np.asarray(tri).reshape(-1, 3)][..., 1].mean(axis=1))
    return float(np.median(np.concatenate(heights))) if heights else None


@dataclass
class Drawn:
    """A scene ready to draw, and what it covers."""

    renderer: TopDownRenderer
    grounds: list[Ground]
    rect: tuple[float, float, float, float]  # local min x, min z, max x, max z of its terrain
    triangles: int
    water: list[tuple[np.ndarray, str, tuple[float, float, float]]]  # `Collector.water`


def build(assets: Assets, parts: list[str], rotation: float = 0.0, offset=(0.0, 0.0), models: Models | None = None,
          rect: tuple[float, float, float, float] | None = None, textures: Textures | None = None,
          where: Callable[[np.ndarray], bool] | None = None, log=print, lift: float = 0.0,
          in_the_way: Callable[[np.ndarray, Callable[[], np.ndarray]], bool] | None = None) -> Drawn:
    """A scene set's terrain and meshes on the GPU, lit for its `rotation` on the atlas. `rect`:
    what's drawn (local x, z), by default its terrains. With `models`, what stands in the 3D
    view is added there too, placed on the atlas (raised by `lift`), where `where` and
    `in_the_way` say, and so is its water (see `Collector`)."""
    scenes = [Hierarchy(assets, assets.asset(p)) for p in parts if not skipped(p)]
    found = terrains(assets, scenes)
    grounds = [ground_of(h, tid, td) for h, tid, _, td in found]
    if rect is None:
        if not grounds:
            raise ValueError("no terrain to say what the scene covers")
        rects = np.array([g.rect for g in grounds])
        rect = (float(rects[:, 0].min()), float(rects[:, 1].min()), float(rects[:, 2].max()), float(rects[:, 3].max()))
    low = min((float(g.heights.min()) for g in grounds), default=-200.0)
    high = max((float(g.heights.max()) for g in grounds), default=800.0)
    renderer = TopDownRenderer(height_range=(low - 300.0, high + 300.0), tex_size=TEXTURE_SIZE, sun=scene_sun(rotation))
    collector = Collector(assets, renderer, models, place_matrix(rotation, offset, lift), rect, textures, where, in_the_way)
    for (h, tid, _, td), g in zip(found, grounds):
        weights, textures, tones, repeat = ground_textures(assets, td)
        renderer.add_ground(g.heights, g.origin, g.cell, weights, textures, tones, repeat, g.holes)
        add_trees(assets, td["_ref"][0], td, h.world(tid)[:3, 3], collector)
    # Not what only casts a shadow: copies inside what's seen, and black proxies of whole
    # mountainsides (`TRN_CrashMountain_ShadowProxy`) that stand out of the ground in 3D.
    for h in scenes:
        for root in h.roots():
            collector.add(collect_renderers(h, root, shadow_casters=False))
    log(f"    {len(grounds)} terrains, {collector.triangles:,} triangles, {len(renderer.layers)} textures")
    renderer.build()
    return Drawn(renderer, grounds, rect, collector.triangles, collector.water)


CHUNK = 2048


def render(drawn: Drawn, mpp: float, rect=None, bare: bool = False) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """The scene from above at `mpp` metres a pixel over `rect` (local; default its terrain):
    colour (uint8 [h, w, 3], row 0 north), heights (NaN where nothing) and light (uint8 [h, w,
    2], see `TopDownRenderer.shade`). `bare`: without what stands on the ground."""
    x0, z0, x1, z1 = rect or drawn.rect
    w, h = math.ceil((x1 - x0) / mpp), math.ceil((z1 - z0) / mpp)
    rgb = np.zeros((h, w, 3), np.uint8)
    heights = np.full((h, w), np.nan, np.float32)
    light = np.zeros((h, w, 2), np.uint8)
    margin = math.ceil(SHADOW_REACH / mpp)
    for cy in range(0, h, CHUNK):
        for cx in range(0, w, CHUNK):
            cw, ch = min(CHUNK, w - cx), min(CHUNK, h - cy)
            px, py = cw + 2 * margin, ch + 2 * margin
            west = x0 + (cx - margin) * mpp
            south = z0 + (h - cy - ch - margin) * mpp
            color, height = drawn.renderer.render(west, south, px * mpp, py * mpp, px, py, bare=bare)
            shade = drawn.renderer.shade()
            inner = slice(margin, margin + ch), slice(margin, margin + cw)
            rgb[cy:cy + ch, cx:cx + cw] = color[inner]
            heights[cy:cy + ch, cx:cx + cw] = height[inner]
            light[cy:cy + ch, cx:cx + cw] = shade[inner]
    return rgb, heights, light


# How a render is lit for the map: the game's own colours, a little lifted, darker where the
# sun (`shade`'s first channel) or the open sky (its second) doesn't reach.
GAMMA = 0.85
SUN_SHARE, SKY_SHARE = 0.3, 0.4
_LIFT = ((np.arange(256, dtype=np.float32) / 255.0) ** GAMMA * 255.0).astype(np.float32)
# Outdoors, what the sun doesn't reach the blue sky still lights: how much of the shade its
# red, green and blue take, measured on the game's snow in and out of shade by the dam.
OUTDOOR_SHADE = (1.0, 0.92, 0.82)


def lit(rgb: np.ndarray, shade: np.ndarray, tint: tuple[float, float, float] | None = None) -> np.ndarray:
    """A render (uint8 [h, w, 3]) lit by its `shade`, as float32 0..255; with a `tint`, its
    colours take that much of the shade each (`OUTDOOR_SHADE`)."""
    sun, sky = shade[..., 0:1] / np.float32(255), shade[..., 1:2] / np.float32(255)
    sun, sky = (1 - SUN_SHARE) + SUN_SHARE * sun, (1 - SKY_SHARE) + SKY_SHARE * sky
    if tint is None:
        return np.minimum(_LIFT[rgb] * sun * sky, 255)
    return np.minimum(_LIFT[rgb] * (1 - (1 - sun * sky) * np.asarray(tint, np.float32)), 255)


def look() -> dict:
    """How the 3D view colours the models, so they match `lit`."""
    return {"gain": 1.0, "gamma": GAMMA}
