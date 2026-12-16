"""The real models that stand on the ground of the 3D view: trees, rocks, buildings.

A game script hands every model it draws from above to `Models` as well, with a key that
says which are the same, and tells the renderer that it stands (`TopDownRenderer.add`), so
the picture of the bare ground leaves it out. `Models.write` then has
`apps/overlay/scripts/pack-models.ts` simplify them (meshoptimizer) into a few levels of
detail and pack them into `games/<id>/3d/objects.bin`, whose format is described there, and
writes their textures as `3d/objects.webp`. `index.json` points at both:

    "objects": {"file": "3d/objects.bin", "textures": {"file": "3d/objects.webp", "tile": 128,
                "columns": 32, "count": 410}, "look": {...}}

`look` is how the app colours the models so they match the game's own map picture; see
`ObjectsInfo` in `apps/overlay/src/lib/objects3d.ts`.
"""
from __future__ import annotations

import json
import os
import shutil
import subprocess
import tempfile
from typing import Callable

import numpy as np
from PIL import Image

import mesh3d
import tiles

OVERLAY = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "apps", "overlay"))
PACKER = os.path.join(OVERLAY, "scripts", "pack-models.ts")
TEXTURE_TILE = 128
TEXTURE_COLUMNS = 32
NO_TILING = (1.0, 1.0, 0.0, 0.0)
# Side of the ground's picture tiles (pixels): as large on the map as a tile of the terrain
# MapLibre drapes them on. It matches every picture in view with every terrain tile, each frame.
GROUND_TILE = 512
# How much wider gaps in the ground's pictures get further out (pixels). The app's ground is a
# mesh with a corner every 4 to 5 of them: a narrower gap leaves part of the wall in it.
GROUND_GAP = 4

Geometry = tuple[np.ndarray, "np.ndarray | None", list[tuple[np.ndarray, int]]]


def sizes(low: np.ndarray, high: np.ndarray, matrices: np.ndarray) -> np.ndarray:
    """The longest side of each copy of a model with these bounds, in metres."""
    return (np.linalg.norm(matrices[:, :, :3], axis=1) * (high - low)).max(axis=1)


def small_texture(rgba: np.ndarray, side: int = TEXTURE_TILE, cut: bool = True) -> np.ndarray:
    """A texture at the size the 3D view shows it. `cut`: its alpha says where it has gaps,
    which keep no say in the colour of what's left. Otherwise alpha is something else, such
    as how shiny it is, and goes."""
    rgba = np.array(rgba)
    if not cut:
        rgba[..., 3] = 255
    if rgba.shape[0] == side:
        return rgba
    return np.asarray(Image.fromarray(rgba).convert("RGBa").resize((side, side), Image.BOX).convert("RGBA"))


class Models:
    """Collects models on disk as they're read: all of a game's at full detail don't fit in
    memory. `smallest`: what's shorter than this (metres) stays painted on the ground.
    `tile`: pixels a side of their textures."""

    def __init__(self, smallest: float, tile: int = TEXTURE_TILE):
        self.smallest = smallest
        self.tile = tile
        self.folder = tempfile.mkdtemp(prefix="game-maps-models-")
        self._file = open(os.path.join(self.folder, "models.bin"), "wb")
        self._models: dict[object, dict | None] = {}
        self._copies: dict[object, list[np.ndarray]] = {}
        self._materials: dict[tuple, int] = {}

    def standing(self, low: np.ndarray, high: np.ndarray, matrices: np.ndarray) -> np.ndarray:
        """Which copies of a model are big enough to stand, rather than be painted."""
        return sizes(low, high, matrices) >= self.smallest

    def material(self, layer: int, tint, clip: float | None, tiling=NO_TILING, solid: bool = False, share: float = 1.0) -> int:
        """A material by its texture (-1: none), colour and the alpha below which it's a gap.
        `share` is how much of it shows over the colour of its depth (`look`'s `ramp`).
        `solid`: the game doesn't draw its back, so the app doesn't either. The front is where
        a triangle's (b - a) x (c - a) points, as in Unity; Unreal's are the other way round."""
        key = (int(layer), *(round(float(c), 3) for c in tint[:3]), round(float(clip or 0), 3), *(float(t) for t in tiling), float(share), bool(solid))
        return self._materials.setdefault(key, len(self._materials))

    def add(self, key: object, matrices: np.ndarray, geometry: Callable[[], Geometry]) -> None:
        """Adds copies ([n, 3, 4] world matrices) of the model `key`. Its `geometry`, the
        positions, texture coordinates and triangles with their material, is only asked for
        the first time."""
        if key not in self._models:
            self._models[key] = self._write(*geometry())
        if self._models[key] is not None and len(matrices):
            self._copies.setdefault(key, []).append(np.asarray(matrices, dtype="<f4").reshape(-1, 12))

    def _put(self, array: np.ndarray, dtype: str) -> int:
        offset = self._file.tell()
        self._file.write(np.ascontiguousarray(array, dtype=dtype).tobytes())
        return offset

    def _write(self, positions: np.ndarray, uv: np.ndarray | None, parts: list[tuple[np.ndarray, int]]) -> dict | None:
        parts = [(triangles, material) for triangles, material in parts if len(triangles)]
        if not parts:
            return None
        # A static batch shares one big list of vertices between many models.
        used, remapped = np.unique(np.concatenate([t.reshape(-1) for t, _ in parts]), return_inverse=True)
        out = {"vertices": len(used), "positions": self._put(positions[used], "<f4"), "uv": -1 if uv is None else self._put(uv[used], "<f4"), "parts": []}
        at = 0
        for triangles, material in parts:
            count = triangles.size
            out["parts"].append({"material": material, "indices": count, "offset": self._put(remapped[at:at + count], "<u4")})
            at += count
        return out

    def write(self, layers: list[np.ndarray], out: str, map_id: str, look: dict) -> None:
        """Packs everything collected into `out`'s `3d` folder. `layers` are the textures
        the materials name, as `TopDownRenderer` has them (row 0 is v = 0)."""
        folder = os.path.join(out, "3d")
        os.makedirs(folder, exist_ok=True)
        try:
            models = []
            for key, model in self._models.items():
                if model is not None and key in self._copies:
                    copies = np.concatenate(self._copies[key])
                    models.append({**model, "copies": len(copies), "matrices": self._put(copies, "<f4")})
            self._file.close()
            # Only the textures that something still uses.
            kept: dict[int, int] = {}
            materials = []
            cut = {layer for layer, _, _, _, clip, *_ in self._materials if clip > 0}
            for layer, *rest in self._materials:
                r, g, b, clip, su, sv, ou, ov, share, solid = rest
                if layer >= 0:
                    layer = kept.setdefault(layer, len(kept))
                materials.append({"layer": layer, "tint": [r, g, b], "clip": clip, "tiling": [su, sv, ou, ov], "share": share, "solid": solid})
            with open(os.path.join(self.folder, "models.json"), "w") as f:
                json.dump({"materials": materials, "models": models}, f)
            textures = None
            if kept:
                rows = -(-len(kept) // TEXTURE_COLUMNS)
                sheet = np.zeros((rows * self.tile, TEXTURE_COLUMNS * self.tile, 4), np.uint8)
                for layer, slot in kept.items():
                    y, x = slot // TEXTURE_COLUMNS * self.tile, slot % TEXTURE_COLUMNS * self.tile
                    sheet[y:y + self.tile, x:x + self.tile] = small_texture(layers[layer], self.tile, layer in cut)
                Image.fromarray(sheet).save(os.path.join(folder, "objects.webp"), "WEBP", quality=82, method=6)
                textures = {"file": "3d/objects.webp", "tile": self.tile, "columns": TEXTURE_COLUMNS, "count": len(kept)}
            subprocess.run(["bun", PACKER, self.folder, os.path.abspath(os.path.join(folder, "objects.bin"))], cwd=OVERLAY, check=True)
            mesh3d.update_index(out, map_id, objects={"file": "3d/objects.bin", **({"textures": textures} if textures else {}), "look": look})
        finally:
            self.discard()

    def discard(self) -> None:
        self._file.close()
        shutil.rmtree(self.folder, ignore_errors=True)


def cell_heights(heights: np.ndarray, side: int) -> np.ndarray:
    """A height grid at `side` samples a side, each the average of what's known there."""
    if heights.ndim != 2 or heights.shape[0] != heights.shape[1] or side < 1 or heights.shape[0] % side:
        raise ValueError("heights must divide evenly into terrain samples")
    step = heights.shape[0] // side
    cells = heights.reshape(side, step, side, step)
    known = ~np.isnan(cells)
    count = known.sum(axis=(1, 3))
    return np.divide(cells.sum(axis=(1, 3), where=known), count, out=np.full((side, side), np.nan, np.float32), where=count > 0).astype(np.float32)


def write_ground(bare: Image.Image, full: Image.Image, heights: np.ndarray, level: float, span: float, out: str, map_id: str,
                 tile_zoom: int, tile_x: int, tile_y: int, max_zoom: int) -> None:
    """The ground the models stand on: its `heights` (row 0 north, over the map's `span`
    metres; where they're NaN it eases to `level`), and the pictures laid over it. Close up
    those are of the `bare` ground; further out, where the models are too small to be
    drawn, they're the map's own (`full`). Where they're see-through, the ground has a hole."""
    grid = cell_heights(heights, mesh3d.DEM_TILE * 2 ** (max_zoom - tile_zoom))
    mesh3d.fill_margins(grid, span / grid.shape[0], level)
    terrain = mesh3d.write_terrain(grid, out, tile_zoom, tile_x, tile_y, max_zoom, folder="ground-dem")
    overview = full.resize((bare.width // 2, bare.height // 2), Image.LANCZOS)
    lo, hi = tiles.write_tiles(overview, out, tile_zoom, tile_x, tile_y, "ground", detail=bare, folder="3d", gap=GROUND_GAP if bare.mode == "RGBA" else 0, side=GROUND_TILE)
    pictures = {"url": "3d/ground/{z}/{x}/{y}.webp", "tileSize": GROUND_TILE, "minNativeZoom": lo, "maxNativeZoom": hi}
    mesh3d.update_index(out, map_id, ground={"terrain": terrain, "pictures": pictures})
