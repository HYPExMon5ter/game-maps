"""The real models that stand on the ground of the 3D view: trees, rocks, buildings.

A game script hands every model it draws from above to `Models` as well, with a key that
says which are the same, and tells the renderer that it stands (`TopDownRenderer.add`), so
the picture of the bare ground leaves it out. `Models.write` then has
`apps/overlay/scripts/pack-models.ts` simplify them (meshoptimizer) into a few levels of
detail and pack them into `games/<id>/3d/objects.bin`, whose format is described there, and
writes their textures as `3d/objects.webp`. `index.json` points at both:

    "objects": {"file": "3d/objects.bin", "near": "3d/near.bin",
                "textures": {"file": "3d/objects.webp", "tile": 64, "columns": 32, "count": 410,
                             "sharp": {"file": "3d/sharp.webp", "tile": 256, "columns": 16, "count": 128}},
                "look": {...}}

`look` is how the app colours the models so they match the game's own map picture. `near` has
the small ones, which only show close to the camera, and `sharp` larger pictures of the first
textures, which are those most of what's in sight is covered with. App versions up to 0.11
leave out those two. See `ObjectsInfo` in `apps/overlay/src/lib/objects3d.ts`.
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
# The most textures that are there in a larger size as well, and that size. Each takes 350 KB
# of the graphics card's memory. In Grounded 2 this many cover 93% of what's in sight.
SHARP = 128
SHARP_TILE = 256
SHARP_COLUMNS = 16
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


def small_texture(rgba: np.ndarray, side: int = TEXTURE_TILE, clip: float = 0.0) -> np.ndarray:
    """A texture at the size the 3D view shows it. `clip`: the alpha below which it's a gap.
    Gaps have no say in the colour of what's left, and as much is left as there was: thin
    things would otherwise vanish. Without it alpha is something else, such as how shiny it
    is, and goes."""
    rgba = np.array(rgba)
    if not clip:
        rgba[..., 3] = 255
    if rgba.shape[0] == side:
        return rgba
    there = float((rgba[..., 3] >= clip * 255).mean())
    small = np.array(Image.fromarray(rgba).convert("RGBa").resize((side, side), Image.BOX).convert("RGBA"))
    if clip and 0 < there < 1:
        edge = float(np.quantile(small[..., 3], 1 - there))
        small[..., 3] = np.minimum(np.ceil(small[..., 3] * (clip * 255 / max(edge, 1))), 255)
    return small


def _area(corners: np.ndarray, triangles: np.ndarray) -> float:
    """How large the surface of some triangles is, in space or on a texture."""
    a, b, c = np.asarray(corners, np.float64)[triangles].transpose(1, 0, 2)
    b, c = b - a, c - a
    squares = (b * b).sum(axis=1) * (c * c).sum(axis=1) - (b * c).sum(axis=1) ** 2
    return float(np.sqrt(np.maximum(squares, 0)).sum() / 2)


def pixels_per_metre(game_dir: str, map_id: str) -> float:
    """How large a metre gets on a map where its zoom ends, as game.json has it."""
    with open(os.path.join(game_dir, "game.json"), encoding="utf-8") as f:
        game_map = next(m for m in json.load(f)["maps"] if m["id"] == map_id)
    projection = game_map["projection"]
    return 512 * 2 ** (game_map["tiles"]["maxZoom"] - projection["tileZoom"]) / (projection["maxEast"] - projection["minEast"])


class Models:
    """Collects models on disk as they're read: all of a game's at full detail don't fit in
    memory. `smallest`: what's shorter than this (metres) stays painted on the ground.
    `tile`: pixels a side of their textures. `far`: what's shorter than this is only there
    close to the camera. `closest`: pixels a metre the camera gets to at most, which says
    which textures are worth a larger picture (default: where the map's zoom ends).
    `leaves`: triangles left of a model's cut-out leaves at each level of detail, for a game
    whose trees are only a few dozen cards, which the packer's default would thin to poles."""

    def __init__(self, smallest: float, tile: int = TEXTURE_TILE, far: float = 0.0, closest: float | None = None,
                 leaves: tuple[int, int, int, int] | None = None):
        self.smallest = smallest
        self.tile = tile
        self.far = far
        self.closest = closest
        self.leaves = leaves
        self.folder = tempfile.mkdtemp(prefix="game-maps-models-")
        self._file = open(os.path.join(self.folder, "models.bin"), "wb")
        self._models: dict[object, dict | None] = {}
        self._copies: dict[object, list[np.ndarray]] = {}
        self._materials: dict[tuple, int] = {}

    def standing(self, low: np.ndarray, high: np.ndarray, matrices: np.ndarray) -> np.ndarray:
        """Which copies of a model are big enough to stand, rather than be painted."""
        return sizes(low, high, matrices) >= self.smallest

    def material(self, layer: int, tint, clip: float | None, tiling=NO_TILING, solid: bool = False, share: float = 1.0,
                 glow: float = 0.0) -> int:
        """A material by its texture (-1: none), colour and the alpha below which it's a gap.
        `share` is how much of it shows over the colour of its depth (`look`'s `ramp`).
        `solid`: the game doesn't draw its back, so the app doesn't either. The front is where
        a triangle's (b - a) x (c - a) points, as in Unity; Unreal's are the other way round.
        `glow`: how much of its colour shows whatever the light (1: it glows)."""
        key = (int(layer), *(round(float(c), 3) for c in tint[:3]), round(float(clip or 0), 3), *(float(t) for t in tiling), float(share), bool(solid),
               round(float(glow), 3))
        return self._materials.setdefault(key, len(self._materials))

    def add(self, key: object, matrices: np.ndarray, geometry: Callable[[], Geometry]) -> None:
        """Adds copies ([n, 3, 4] world matrices) of the model `key`. Its `geometry`, the
        positions, texture coordinates and triangles with their material, is only asked for
        the first time."""
        if key not in self._models:
            self._models[key] = self._write(*geometry())
        if self._models[key] is not None and len(matrices):
            self._copies.setdefault(key, []).append(np.asarray(matrices, dtype="<f4").reshape(-1, 12))

    def keep(self, where: Callable[[np.ndarray, np.ndarray, np.ndarray], np.ndarray]) -> None:
        """Leaves out the copies that `where` says no to, given where they are and the low and
        high corners of the box round each (all [n, 3])."""
        for key, copies in list(self._copies.items()):
            together = np.concatenate(copies)
            at = together[:, 3::4]
            low, high = self._models[key]["low"], self._models[key]["high"]
            turn = together.reshape(-1, 3, 4)[:, :, :3]
            middle, half = turn @ ((low + high) / 2) + at, np.abs(turn) @ ((high - low) / 2)
            left = together[np.asarray(where(at, middle - half, middle + half), bool)]
            if len(left):
                self._copies[key] = [left]
            else:
                del self._copies[key]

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
            out["parts"].append({"material": material, "indices": count, "offset": self._put(remapped[at:at + count], "<u4"),
                                 "area": _area(positions, triangles), "pictured": 0.0 if uv is None else _area(uv, triangles)})
            at += count
        return {**out, "low": positions[used].min(axis=0), "high": positions[used].max(axis=0)}

    def _sharpest(self, models: list[dict], closest: float) -> list[int]:
        """The textures worth having in a larger size, most first: those that cover the most,
        of which the map's closest zoom (`closest` pixels a metre) shows more than there is."""
        materials = list(self._materials)
        covered: dict[int, np.ndarray] = {}
        for model in models:
            squares = (np.linalg.norm(model["copies"][:, :3, :3], axis=1).max(axis=1).astype(np.float64) ** 2).sum()
            for part in model["parts"]:
                layer, *_, su, sv, _, _, _, _, _ = materials[part["material"]]
                if layer >= 0:
                    repeats = part["pictured"] * abs(su * sv) * len(model["copies"])
                    covered[layer] = covered.get(layer, np.zeros(2)) + (part["area"] * squares, repeats)
        blurred = {layer: area for layer, (area, repeats) in covered.items() if area > repeats * (self.tile * 1.5 / closest) ** 2}
        return sorted(blurred, key=blurred.get, reverse=True)[:SHARP]

    def write(self, layers: list[np.ndarray], out: str, map_id: str, look: dict) -> None:
        """Packs everything collected as the map's `objects` (see `pack`)."""
        mesh3d.update_index(out, map_id, objects=self.pack(layers, out, map_id, look))

    def pack(self, layers: list[np.ndarray], out: str, map_id: str, look: dict, prefix: str = "") -> dict:
        """Packs everything collected into `out`'s `3d` folder, in files whose names start with
        `prefix`, and says which. `layers` are the textures the materials name, as
        `TopDownRenderer` has them (row 0 is v = 0)."""
        folder = os.path.join(out, "3d")
        os.makedirs(folder, exist_ok=True)
        try:
            models = []
            for key, model in self._models.items():
                if model is not None and key in self._copies:
                    copies = np.concatenate(self._copies[key])
                    models.append({**model, "copies": copies.reshape(-1, 3, 4)})
            # The ones there's a larger picture of first, and only those that something still uses.
            sharp = self._sharpest(models, self.closest or pixels_per_metre(out, map_id))
            kept = {layer: slot for slot, layer in enumerate(sharp)}
            materials, cut = [], {}
            for layer, r, g, b, clip, su, sv, ou, ov, share, solid, glow in self._materials:
                # Many a shader that can cut things out has nothing to cut.
                if clip and (layer < 0 or layers[layer][..., 3].min() >= clip * 255):
                    clip = 0.0
                if layer >= 0:
                    cut[layer] = max(cut.get(layer, 0.0), clip)
                    layer = kept.setdefault(layer, len(kept))
                materials.append({"layer": layer, "tint": [r, g, b], "clip": clip, "tiling": [su, sv, ou, ov], "share": share, "solid": solid,
                                  **({"glow": glow} if glow else {})})

            def pack(some: list[dict], file: str, near: bool) -> None:
                with open(os.path.join(self.folder, "models.json"), "w") as f:
                    json.dump({**({"near": self.far} if near else {}), **({"leaves": list(self.leaves)} if self.leaves else {}),
                               "materials": materials, "models": some}, f)
                subprocess.run(["bun", PACKER, self.folder, os.path.abspath(os.path.join(folder, prefix + file))], cwd=OVERLAY, check=True)

            def sheet(some: list[int], side: int, columns: int, file: str) -> dict:
                rows = -(-len(some) // columns)
                pixels = np.zeros((rows * side, columns * side, 4), np.uint8)
                for slot, layer in enumerate(some):
                    y, x = slot // columns * side, slot % columns * side
                    pixels[y:y + side, x:x + side] = small_texture(layers[layer], side, cut[layer])
                Image.fromarray(pixels).save(os.path.join(folder, prefix + file), "WEBP", quality=82, method=6)
                return {"file": f"3d/{prefix}{file}", "tile": side, "columns": columns, "count": len(some)}

            def placed(near: bool) -> list[dict]:
                """The models with the copies that are only there close to the camera, or the others."""
                out = []
                for model in models:
                    copies = model["copies"][(sizes(model["low"], model["high"], model["copies"]) < self.far) == near]
                    if len(copies):
                        out.append({**{k: model[k] for k in ("vertices", "positions", "uv", "parts")}, "copies": len(copies), "matrices": self._put(copies, "<f4")})
                self._file.flush()
                return out

            info = {"file": f"3d/{prefix}objects.bin"}
            pack(placed(False), "objects.bin", False)
            if small := placed(True):
                pack(small, "near.bin", True)
                info["near"] = f"3d/{prefix}near.bin"
            if kept:
                info["textures"] = sheet(list(kept), self.tile, TEXTURE_COLUMNS, "objects.webp")
                if sharp:
                    info["textures"]["sharp"] = sheet(sharp, SHARP_TILE, SHARP_COLUMNS, "sharp.webp")
            return {**info, "look": look}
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
                 tile_zoom: int, tile_x: int, tile_y: int, max_zoom: int, bare_zooms: int = 1, detail: dict | None = None) -> None:
    """The ground the models stand on: its `heights` (row 0 north, over the map's `span`
    metres; where they're NaN it eases to `level`), and the pictures laid over it. In the
    `bare_zooms` closest zooms those are of the `bare` ground; further out, where the models
    are too small to be drawn, they're the map's own (`full`). Where they're see-through,
    the ground has a hole. `detail`: what's laid over those pictures up close, written
    already (`ground.detail` in the index)."""
    grid = cell_heights(heights, mesh3d.DEM_TILE * 2 ** (max_zoom - tile_zoom))
    mesh3d.fill_margins(grid, span / grid.shape[0], level)
    terrain = mesh3d.write_terrain(grid, out, tile_zoom, tile_x, tile_y, max_zoom, folder="ground-dem")
    overview = full.resize((bare.width // 2, bare.height // 2), Image.LANCZOS)
    lo, hi = tiles.write_tiles(overview, out, tile_zoom, tile_x, tile_y, "ground", detail=bare, detail_zooms=bare_zooms, folder="3d", gap=GROUND_GAP if bare.mode == "RGBA" else 0, side=GROUND_TILE)
    pictures = {"url": "3d/ground/{z}/{x}/{y}.webp", "tileSize": GROUND_TILE, "minNativeZoom": lo, "maxNativeZoom": hi}
    ground = {"terrain": terrain, "pictures": pictures}
    if detail:
        ground["detail"] = detail
    mesh3d.update_index(out, map_id, ground=ground)
