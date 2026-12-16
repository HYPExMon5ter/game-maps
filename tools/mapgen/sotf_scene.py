"""The Sons of the Forest island as it looks from the air: the game's own ground textures,
every tree, plant and rock it places, and its buildings, drawn from above in blocks.

`sotf.py` adds water, snow, trails and contours on top and writes the tiles.
"""
from __future__ import annotations

import os
import struct
from dataclasses import dataclass
from typing import Callable

import numpy as np

from models3d import Models
from topdown import TopDownRenderer
from unity_world import Assets, Hierarchy, collect_renderers, read_material, read_mesh, read_texture_rgba

PLANTS_FILE = "sharedassets7.assets"
PLANTS_CACHE = "WorldObjectGroupCache"
PLANT_FILES = (PLANTS_FILE, "resources.assets", "globalgamemanagers.assets", "sharedassets0.assets")
# Scenes with the game's buildings, camps and villages.
BUILDING_SCENES = ("level11", "level12")
BUILDING_FILES = (*BUILDING_SCENES, "sharedassets12.assets", "sharedassets11.assets", "sharedassets10.assets",
                  "sharedassets8.assets", "sharedassets1.assets", *PLANT_FILES)
# Loose items are smaller than a pixel, and pins mark them. Decals are stains on walls.
SKIPPED_OBJECTS = ("pickup", "decal", "_pickupgui_", "dagss", "collision", "snowbank", "trigger")
# Materials that only exist in winter, or draw nothing without the game's own shader.
SKIPPED_MATERIALS = ("scmaterialadapt", "invisible", "shadow", "occlu", "fog", "glow", "lightray", "spiderweb")
# Average colour of the cliffs, with or without a texture of their own.
ROCK_COLOR = (0.56, 0.54, 0.51)

TEXTURE_SIZE = 512
# From this far up a cut-out leaf texture averages to its share of leaf. A fixed cutoff
# would drop sparse ones altogether, so it follows that share, up to this.
LEAF_CUTOFF = 0.3
# The game lights leaves through as well as from above, which turns its olive pictures of
# them into the green they have in the game.
LEAF_TINT = (1.1, 1.3, 1.0)
# Crowns seen from above shade each other. The 3D view doesn't work that out: without this
# its forests would be lighter than the same ones on the map.
CROWN_SHADE = 0.75
SOLID_TINT = (1.2, 1.2, 1.2)
HEIGHT_RANGE = (-250.0, 800.0)
GROUND_REPEAT = 3.5  # metres a ground texture spans in the game


@dataclass
class Placements:
    """Every plant and rock of the island. `kind` indexes `kinds`, the asset file's
    path ids of the objects that name their models."""

    kinds: list[int]
    kind: np.ndarray  # (n,)
    matrix: np.ndarray  # (n, 3, 4) float32, world space


def rotation_matrices(q: np.ndarray) -> np.ndarray:
    """Unit quaternions (x, y, z, w) as [n, 3, 3]."""
    x, y, z, w = q.T
    return np.stack([
        np.stack([1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)], axis=1),
        np.stack([2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)], axis=1),
        np.stack([2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)], axis=1),
    ], axis=1)


def read_placements(raw: bytes) -> Placements:
    """Decodes the game's baked list of plants and rocks. The file carries no type
    information for it. It starts with a table of references to the kinds of object, then
    holds one group per patch of land. A group is arrays of the same length n, each after
    its own length: [12, x, y, z] cells, kinds, (two flags,) positions, rotations, scales,
    and in most groups one more list of numbers."""
    count = struct.unpack_from("<i", raw, 60)[0]
    kinds = [struct.unpack_from("<q", raw, 68 + i * 12)[0] for i in range(count)]
    ints = np.frombuffer(raw, "<i4", len(raw) // 4)
    floats = np.frombuffer(raw, "<f4", len(raw) // 4)
    end = len(ints)

    def group(at: int):
        n = int(ints[at])
        if not 0 < n <= (end - at) // 16 or ints[at + 1] != 12 or ints[at + 1 + 4 * n] != n:
            return None
        if not (ints[at + 1:at + 1 + 4 * n:4] == 12).all():
            return None
        at += 2 + 4 * n
        kind = ints[at:at + n]
        at += n + 2
        arrays = []
        for width in (3, 4, 3):
            if at >= end or ints[at] != n:
                return None
            arrays.append(floats[at + 1:at + 1 + width * n].reshape(n, width))
            at += 1 + width * n
        if at + 1 < end and ints[at] == n and ints[at + 1] != 12:
            at += 1 + n
        return at, kind, arrays

    found, at = [], (64 + count * 12) // 4
    while at < end - 16:
        g = group(at) if ints[at + 1] == 12 else None
        if g is None:
            at += 1
            continue
        at = g[0]
        found.append(g[1:])
    if not found:
        raise SystemExit("the game's list of plants and rocks can't be read; its format may have changed")
    kind = np.concatenate([g[0] for g in found])
    position, rotation, scale = (np.concatenate([g[1][i] for g in found]).astype(np.float64) for i in range(3))
    if kind.min() < 0 or kind.max() >= count or not np.isfinite(position).all():
        raise SystemExit("the game's list of plants and rocks doesn't add up; its format may have changed")
    matrix = np.concatenate([rotation_matrices(rotation) * scale[:, None, :], position[:, :, None]], axis=2)
    return Placements(kinds, kind, matrix.astype(np.float32))


def model_transforms(raw: bytes, name: str, scene: Hierarchy) -> list[int]:
    """The models of one kind of plant or rock, finest first, as transforms in `scene`.
    They follow a -1 in an object that carries no type information: pairs of references
    to a model and to its transform."""
    start = 32 + (len(name) + 3) // 4 * 4
    out: list[int] = []
    for at in range(start, len(raw) - 23, 4):
        file, go, file2, transform = struct.unpack_from("<iqiq", raw, at)
        if file or file2 or transform not in scene.nodes or scene.nodes[transform].go != go:
            continue
        if transform not in out:
            out.append(transform)
    return out


def leaf_texture(rgba: np.ndarray) -> tuple[np.ndarray, float]:
    """A cut-out texture ready to be seen from far away, and its cutoff. The colour hidden
    behind the gaps would bleed into the leaves, so it becomes the leaves' own average."""
    alpha = rgba[..., 3:] / 255.0
    share = float(alpha.mean())
    average = (rgba[..., :3] * alpha).sum(axis=(0, 1)) / max(alpha.sum(), 1e-6)
    out = rgba.copy()
    out[..., :3] = (rgba[..., :3] * alpha + average * (1 - alpha)).round()
    return out, min(LEAF_CUTOFF, max(0.05, share * 0.8))


class Scene:
    """The island on the GPU. `render` draws any rectangle of it. What's big enough to stand
    in the 3D view is added to `models` as well; `packed` gets their textures before they're
    sent off."""

    def __init__(self, data_dir: str, terrain: dict, models: Models | None = None, packed: Callable[[list[np.ndarray]], None] | None = None):
        self.data_dir = data_dir
        self.terrain = terrain
        self.models = models
        self.gpu = TopDownRenderer(HEIGHT_RANGE, TEXTURE_SIZE)
        self.cutoffs: dict[object, float] = {}  # picture -> alpha below which it is a gap
        x0, _, z0 = terrain["origin"]
        self.gpu.add_ground(terrain["heights"], (x0, z0), terrain["cell"], terrain["ground_weights"],
                            terrain["ground_textures"], terrain["ground_tones"], GROUND_REPEAT)
        self._add_plants()
        self._add_buildings()
        if packed is not None:
            packed(self.gpu.layers)
        self.gpu.build()

    def _material(self, assets: Assets, ref, plain=None):
        """(texture layer, tint, cutoff, tiling, whether only its front is drawn) of a material, None when it isn't drawn.
        `plain` is the colour a cliff has on average, and all over without a texture."""
        untextured = (-1, (*plain, 1.0), None, (1.0, 1.0, 0.0, 0.0), True) if plain else None
        if ref is None:
            return untextured
        m = read_material(assets, ref)
        name = m.name.lower()
        winter = name.endswith("snow") and not name.endswith("nosnow")
        if winter or any(word in name for word in SKIPPED_MATERIALS) or (m.transparent and m.alpha_clip is None):
            return None
        rgba = None
        leafy = m.alpha_clip is not None
        picture = (m.texture, m.cutout, leafy)
        if m.texture is not None and picture not in self.gpu.layer_index:
            rgba = read_texture_rgba(assets, m.texture, TEXTURE_SIZE)
            if rgba is None:
                return None
            if leafy:
                outline = read_texture_rgba(assets, m.cutout, TEXTURE_SIZE) if m.cutout else None
                if outline is not None:
                    rgba = np.dstack([rgba[..., :3], outline[..., 0]])
                rgba, self.cutoffs[picture] = leaf_texture(rgba)
        layer = self.gpu.texture_layer(picture, rgba) if m.texture is not None else -1
        if layer < 0 and min(m.color[:3]) > 0.98:
            return untextured  # plain white: the colour comes from the game's shader
        # Plants keep a placeholder pink there, fully transparent.
        color = m.color[:3] if m.color[3] > 0 else (1.0, 1.0, 1.0)
        tint = LEAF_TINT if leafy else SOLID_TINT
        if plain and layer >= 0:
            # The game blends several pictures on its cliffs, the first of them nearly white.
            color, tint = plain, 1 / np.maximum(self.gpu.layers[layer][..., :3].mean(axis=(0, 1)) / 255.0, 0.05)
        return layer, (*(c * t for c, t in zip(color, tint)), 1.0), self.cutoffs.get(picture, LEAF_CUTOFF) if leafy else None, m.tiling, not m.two_sided

    def _add_plants(self) -> None:
        assets = Assets()
        assets.load(*[os.path.join(self.data_dir, f) for f in PLANT_FILES])
        objects = assets.objects[PLANTS_FILE]
        cache = next((o for o in objects.values() if o.type.name == "MonoBehaviour" and o.byte_size > 1 << 20 and o.peek_name() == PLANTS_CACHE), None)
        if cache is None:
            raise SystemExit(f"no {PLANTS_CACHE} in {PLANTS_FILE}")
        placed = read_placements(cache.get_raw_data())
        scene = Hierarchy(assets, PLANTS_FILE)
        order = np.argsort(placed.kind, kind="stable")
        starts = np.searchsorted(placed.kind[order], np.arange(len(placed.kinds) + 1))
        missing = []
        for k, pid in enumerate(placed.kinds):
            copies = placed.matrix[order[starts[k]:starts[k + 1]]]
            if not len(copies):
                continue
            locator = objects[pid]
            name = locator.peek_name()
            models = model_transforms(locator.get_raw_data(), name, scene)
            drawn = False
            # The second model has the first one's outline at a fraction of its triangles.
            for transform in models[1:2] + models[:1]:
                drawn = self._add_copies(assets, scene, transform, copies, ROCK_COLOR if "cliff" in name.lower() else None)
                if drawn:
                    break
            if not drawn:
                missing.append(f"{name} ({len(copies)})")
        print(f"placed {len(placed.kind)} plants and rocks; no model for: {', '.join(missing) or 'none'}")

    def _add_copies(self, assets: Assets, scene: Hierarchy, transform: int, copies: np.ndarray, plain) -> bool:
        parts = []  # (positions, texture coordinates, triangles, material) of each that shows
        # A model is placed where its root goes, so only transforms below the root count.
        to_root = np.linalg.inv(scene.world(transform)) if np.linalg.det(scene.world(transform)[:3, :3]) else np.eye(4)
        root = np.diag([*np.linalg.norm(scene.local(transform)[:3, :3], axis=0), 1.0])
        for rd in collect_renderers(scene, transform, include_inactive=True):
            mesh = read_mesh(assets, rd.mesh)
            if mesh is None:
                continue
            m = root @ to_root @ rd.matrix
            pos = (mesh.positions @ m[:3, :3].T + m[:3, 3]).astype(np.float32)
            for triangles, ref in zip(mesh.submeshes[rd.parts], rd.materials):
                material = self._material(assets, ref, plain)
                if material is not None and len(triangles):
                    parts.append((pos, mesh.uv, triangles, material))
        if not parts:
            return False
        stands = np.zeros(len(copies), bool)
        if self.models is not None:
            used = np.concatenate([pos[np.unique(triangles)] for pos, _, triangles, _ in parts])
            stands = self.models.standing(used.min(axis=0), used.max(axis=0), copies)
            self.models.add((PLANTS_FILE, transform), copies[stands], lambda: self._joined(parts))
        for pos, coordinates, triangles, (layer, tint, clip, (su, sv, ou, ov), _) in parts:
            uv = coordinates * (su, sv) + (ou, ov) if coordinates is not None else None
            for standing in (False, True):
                some = copies[stands == standing]
                self.gpu.add_instanced(pos, triangles, some, np.tile(np.float32(tint), (len(some), 1)), uv, layer, clip, standing)
        return True

    def _joined(self, parts):
        """The meshes of one plant as a single one."""
        positions = np.concatenate([pos for pos, *_ in parts])
        uv = np.concatenate([np.zeros((len(pos), 2), np.float32) if coordinates is None else coordinates for pos, coordinates, *_ in parts])
        first = np.cumsum([0, *(len(pos) for pos, *_ in parts)])
        listed = []
        for start, (_, _, triangles, (layer, tint, clip, tiling, solid)) in zip(first, parts):
            shade = 1.0 if clip is None else CROWN_SHADE
            listed.append((triangles + start, self.models.material(layer, [c * shade for c in tint[:3]], clip, tiling, solid)))
        return positions, uv, listed

    def _add_buildings(self) -> None:
        assets = Assets()
        assets.load(*[p for f in BUILDING_FILES if os.path.exists(p := os.path.join(self.data_dir, f))])
        count = 0
        for key in BUILDING_SCENES:
            scene = Hierarchy(assets, key)
            for root in scene.roots():
                if any(word in scene.nodes[root].name.lower() for word in SKIPPED_OBJECTS):
                    continue
                for rd in collect_renderers(scene, root):
                    if any(word in rd.path.lower() for word in SKIPPED_OBJECTS):
                        continue
                    mesh = read_mesh(assets, rd.mesh)
                    if mesh is None:
                        continue
                    pos, parts = rd.geometry(mesh)
                    shown = [(triangles, material) for triangles, ref in zip(parts, rd.materials)
                             if len(triangles) and (material := self._material(assets, ref)) is not None]
                    if not shown:
                        continue
                    stands = self._add_building(rd, mesh, pos, shown)
                    for triangles, (layer, tint, clip, (su, sv, ou, ov), _) in shown:
                        uv = mesh.uv * (su, sv) + (ou, ov) if mesh.uv is not None else None
                        self.gpu.add(pos, uv, triangles, layer, tint, clip, stands)
                        count += 1
        print(f"placed {count} building parts")

    def _add_building(self, rd, mesh, pos: np.ndarray, shown: list) -> bool:
        """Adds a part of a building to the 3D view's models. Whether it stands there: what's
        small, or under the ground like a bunker's rooms, doesn't."""
        if self.models is None:
            return False
        used = np.unique(np.concatenate([triangles.reshape(-1) for triangles, _ in shown]))
        low, high = pos[used].min(axis=0), pos[used].max(axis=0)
        if (high - low).max() < self.models.smallest or high[1] < self._ground((low + high) / 2):
            return False
        key = (rd.mesh, rd.parts.start, rd.parts.stop, tuple(rd.materials))
        self.models.add(key, np.asarray(rd.matrix, np.float32)[None, :3],
                        lambda: (mesh.positions, mesh.uv, [(triangles, self.models.material(*material)) for triangles, material in shown]))
        return True

    def _ground(self, at: np.ndarray) -> float:
        """The terrain's height at a point of the world (its nearest sample)."""
        heights, cell, (x0, _, z0) = self.terrain["heights"], self.terrain["cell"], self.terrain["origin"]
        row, column = (np.clip(round(float(v) / cell), 0, len(heights) - 1) for v in (at[2] - z0, at[0] - x0))
        return float(heights[row, column])

    def render(self, east: float, north: float, side: float, px: int, bare: bool = False):
        """Colour and height of the square from (east, north), `side` metres wide. `bare`
        leaves out what stands there in the 3D view."""
        return self.gpu.render(east, north, side, side, px, px, bare=bare)

    def release(self) -> None:
        self.gpu.release()
