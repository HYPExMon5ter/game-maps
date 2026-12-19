"""Floor plans of The Long Dark's interiors, drawn top-down on the GPU from their meshes.

An interior is its own scene: a building, a cave or mine, or (the prison yard) a walled
outdoor zone. Seen from above, ceilings and roofs hide everything, so a plan leaves out:

- in a building, what faces down (ceilings, the undersides of beams) and whatever lies
  more than `STOREY` metres above the floor the player comes in on. That floor's rooms show
  with what stands in them; floors above it are left out (their pins still show).
  Walls are upright and nothing from straight above, so they're inked as lines where they
  stand at that floor's height;
- in a cave or mine, whose floor rises and falls, what faces down (the rock overhead) and
  whatever is more than `CAVE_HEADROOM` above the places a player stands nearest it;
- outdoors, only what faces down: it's seen as from the sky, terrain included.

The picture is then toned to sit beside the game's hand-drawn region maps: the meshes'
own colours, faded towards the maps' paper, with dark ink for walls and edges.
"""
from __future__ import annotations

import math
import os
import sys
from dataclasses import dataclass

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import topdown  # noqa: E402
from topdown import TopDownRenderer, in_context  # noqa: E402
from unity_world import Assets, Hierarchy, collect_renderers, read_material, read_mesh, read_texture_rgba  # noqa: E402

BUILDING, CAVE, OUTDOOR = "building", "cave", "outdoor"
STOREY = 2.5  # metres above the floor that are drawn in a building
CAVE_HEADROOM = 3.0  # metres above the nearby standing places drawn in a cave or mine
WALL_LOW, WALL_HIGH = 0.5, 2.0  # a wall is upright between these heights over the floor
UPRIGHT = 0.25  # |normal.y| below this is upright (a wall)
REACH = 6.0  # metres a plan reaches past the outermost place a player stands
TEXTURE_SIZE = 64
# The paper and ink of the game's map art (sampled from `map_bg_*`).
PAPER = np.array([152, 144, 131], np.float32)
INK = (46, 40, 35)
TONE = 0.55  # how much of the meshes' own colour stays
UNLIT = (0.6, 0.6, 0.6, 1.0)

CUT_FRAGMENT = topdown.FRAGMENT.replace(
    "uniform vec3 u_sun;", "uniform vec3 u_sun;\nuniform sampler2D u_cut;\nuniform vec4 u_cut_rect;"
).replace(
    "void main() {\n    vec4 c = v_tint;",
    "void main() {\n    if (v_pos.y > texture(u_cut, (v_pos.xz - u_cut_rect.xy) * u_cut_rect.zw).r) discard;\n    vec4 c = v_tint;",
)
assert "u_cut_rect" in CUT_FRAGMENT and "discard;\n    vec4" in CUT_FRAGMENT, "topdown.FRAGMENT changed: update CUT_FRAGMENT"
CUT_CELL = 1.0  # metres between samples of the cut


class PlanRenderer(TopDownRenderer):
    """A top-down renderer that leaves out everything above a height that varies over the
    plan: `cut` (float32 [rows, columns], row 0 at `origin`'s north) every `CUT_CELL`."""

    def __init__(self, cut: np.ndarray, origin: tuple[float, float], tex_size: int = TEXTURE_SIZE):
        super().__init__((-1000.0, 1000.0), tex_size)
        self.prog = self.ctx.program(vertex_shader=topdown.VERTEX, fragment_shader=CUT_FRAGMENT)
        self.cut, self.origin = np.ascontiguousarray(cut, np.float32), origin

    @in_context
    def build(self):
        TopDownRenderer.build.__wrapped__(self)
        rows, columns = self.cut.shape
        self.cut_texture = self.ctx.texture((columns, rows), 1, self.cut, dtype="f4")
        self.cut_texture.repeat_x = self.cut_texture.repeat_y = False
        self.cut_texture.use(1)
        self.prog["u_cut"].value = 1
        self.prog["u_cut_rect"].value = (*self.origin, 1 / (columns * CUT_CELL), 1 / (rows * CUT_CELL))

    def release(self) -> None:
        if getattr(self, "cut_texture", None) is not None and self.ctx is not None:
            with self.ctx:
                self.cut_texture.release()
            self.cut_texture = None
        super().release()


def cut_heights(mode: str, floor: float, standing: np.ndarray, origin: tuple[float, float], shape: tuple[int, int]) -> np.ndarray:
    """The height above which a plan leaves everything out, every `CUT_CELL` metres from
    `origin`: a storey over the floor in a building; in a cave, headroom over the place a
    player stands nearest each spot, so a passage's rock ceiling goes and the rock beside
    it stays, wherever the passage climbs or drops."""
    if mode == BUILDING:
        return np.full(shape, floor + STOREY, np.float32)
    if mode == OUTDOOR:
        return np.full(shape, 1e4, np.float32)
    from scipy.spatial import cKDTree

    rows, columns = shape
    z, x = np.mgrid[0:rows, 0:columns]
    spots = np.stack([origin[0] + (x + 0.5) * CUT_CELL, origin[1] + (z + 0.5) * CUT_CELL], -1).reshape(-1, 2)
    # The highest of the nearest few: between two places on a slope the floor is in view.
    k = min(3, len(standing))
    _, nearest = cKDTree(standing[:, [0, 2]]).query(spots, k=k)
    heights = standing[nearest.reshape(len(spots), k), 1].max(axis=1)
    return (heights + CAVE_HEADROOM).reshape(shape).astype(np.float32)


@dataclass
class Plan:
    image: Image.Image  # RGBA, north up; transparent where nothing was drawn
    bounds: tuple[float, float, float, float]  # local min x, min z, max x, max z it covers
    metres_per_pixel: float
    triangles: int


def normals(pos: np.ndarray, tri: np.ndarray, mirrored: bool) -> np.ndarray:
    """Each triangle's unit normal, the way its front faces."""
    a, b, c = pos[tri[:, 0]], pos[tri[:, 1]], pos[tri[:, 2]]
    n = np.cross(b - a, c - a)
    n /= np.linalg.norm(n, axis=1, keepdims=True) + 1e-12
    return -n if mirrored else n


def geometry(assets: Assets, scenes: list[Hierarchy]):
    """The scenes' visible meshes: (world positions, uv, triangles, material, mirrored)."""
    parts = []
    meshes: dict = {}
    for h in scenes:
        for root in h.roots():
            for rd in collect_renderers(h, root):
                if rd.mesh not in meshes:
                    try:
                        meshes[rd.mesh] = read_mesh(assets, rd.mesh)
                    except Exception:  # one unreadable mesh shouldn't cost the plan
                        meshes[rd.mesh] = None
                md = meshes[rd.mesh]
                if md is None:
                    continue
                pos, subs = rd.geometry(md)
                mirrored = bool(np.linalg.det(np.asarray(rd.matrix)[:3, :3]) < 0)
                for i, tri in enumerate(subs):
                    if len(tri):
                        mat = rd.materials[min(i, len(rd.materials) - 1)] if rd.materials else None
                        parts.append((pos, md.uv, np.asarray(tri), mat, mirrored))
    return parts


def terrains(assets: Assets, scenes: list[Hierarchy], step: int = 2):
    """The scenes' terrains as meshes (every `step`th height sample)."""
    out = []
    for h in scenes:
        for tid in h.nodes:
            t = h.component(tid, "Terrain")
            if not t or not h.active_in_hierarchy(tid):
                continue
            ref = assets.resolve(h.key, t["m_TerrainData"])
            if not ref:
                continue
            hm = assets.tt(ref)["m_Heightmap"]
            res, scale = hm["m_Resolution"], hm["m_Scale"]
            heights = np.asarray(hm["m_Heights"], np.float32).reshape(res, res)[::step, ::step] / 32766 * scale["y"]
            n = heights.shape[0]
            origin = h.world(tid)[:3, 3]
            j, i = np.mgrid[0:n, 0:n]
            pos = np.stack([origin[0] + i * scale["x"] * step, origin[1] + heights, origin[2] + j * scale["z"] * step], -1).reshape(-1, 3)
            q = (j[:-1, :-1] * n + i[:-1, :-1]).reshape(-1)
            tri = np.concatenate([np.stack([q, q + n, q + 1], 1), np.stack([q + 1, q + n, q + n + 1], 1)]).astype(np.uint32)
            out.append((pos.astype(np.float32), None, tri, None, False))
    return out


def render_plan(assets: Assets, scenes: list[Hierarchy], mode: str, floor: float, standing: np.ndarray,
                metres_per_pixel: float) -> Plan | None:
    """The plan of an interior (its scene parts `scenes`) whose player comes in at height
    `floor`. `standing`: [n, 3] places a player stands (arrivals, doors, things to pick up),
    which bound what's drawn: geometry further than `REACH` past them all is scenery seen
    through windows or the outside of the hill a cave is in."""
    parts = geometry(assets, scenes)
    if mode == OUTDOOR:
        parts += terrains(assets, scenes)
    if not parts:
        return None
    top = {BUILDING: floor + STOREY, CAVE: float(standing[:, 1].max()) + CAVE_HEADROOM}.get(mode, 1e4)
    x0, z0, x1, z1 = extent(parts, standing, top)
    px, py = math.ceil((x1 - x0) / metres_per_pixel), math.ceil((z1 - z0) / metres_per_pixel)
    x1, z1 = x0 + px * metres_per_pixel, z0 + py * metres_per_pixel
    cut = cut_heights(mode, floor, standing, (x0, z0), (math.ceil((z1 - z0) / CUT_CELL), math.ceil((x1 - x0) / CUT_CELL)))
    r = PlanRenderer(cut, (x0, z0))
    materials: dict = {}
    walls: list[np.ndarray] = []
    count = 0
    try:
        for pos, uv, tri, mref, mirrored in parts:
            if mref not in materials:
                materials[mref] = material(assets, r, mref)
            mat = materials[mref]
            if mat is None:
                continue
            corners = pos[tri]
            low, high = corners[..., 1].min(axis=1), corners[..., 1].max(axis=1)
            inside = ((corners[..., 0].max(axis=1) > x0) & (corners[..., 0].min(axis=1) < x1)
                      & (corners[..., 2].max(axis=1) > z0) & (corners[..., 2].min(axis=1) < z1))
            ny = normals(pos, tri, mirrored)[:, 1]
            upright = np.abs(ny) < UPRIGHT
            if mode == BUILDING:
                stands = inside & upright & (low < floor + WALL_HIGH) & (high > floor + WALL_LOW)
                if stands.any():
                    walls.append(corners[stands][:, :, [0, 2]])
            keep = inside & (low < top) & (ny > -UPRIGHT) & ~upright
            if keep.any():
                layer, tint, clip = mat
                r.add(pos, uv, tri[keep], layer, tint, clip)
                count += int(keep.sum())
        if not count:
            return None
        r.build()
        rgb, heights = r.render(x0, z0, x1 - x0, z1 - z0, px, py)
        shade = r.shade()
    finally:
        r.release()
    image = tone(rgb, heights, shade)
    if walls:
        ink_walls(image, np.concatenate(walls), (x0, z0), metres_per_pixel)
    return Plan(image, (x0, z0, x1, z1), metres_per_pixel, count)


def material(assets: Assets, r: TopDownRenderer, ref):
    """(texture layer, tint, alpha clip) of a material; None for one that's see-through."""
    if ref is None:
        return -1, UNLIT, None
    try:
        m = read_material(assets, ref)
    except Exception:
        return -1, UNLIT, None
    if m.transparent:
        return None
    layer = r.texture_layer(m.texture, read_texture_rgba(assets, m.texture, r.tex_size)) if m.texture else -1
    return layer, m.color, m.alpha_clip


def extent(parts, standing: np.ndarray, cut: float) -> tuple[float, float, float, float]:
    """The rectangle to draw: around the places a player stands, grown to the geometry
    beside them but no more than `REACH` past them."""
    lo, hi = standing[:, [0, 2]].min(axis=0), standing[:, [0, 2]].max(axis=0)
    near = []
    for pos, _, tri, _, _ in parts:
        p = pos[np.unique(tri)]
        p = p[p[:, 1] < cut][:, [0, 2]]
        near.append(p[((p >= lo - REACH) & (p <= hi + REACH)).all(axis=1)])
    near = np.concatenate(near)
    if len(near):
        lo, hi = np.minimum(lo, near.min(axis=0)), np.maximum(hi, near.max(axis=0))
    return float(lo[0]) - 1, float(lo[1]) - 1, float(hi[0]) + 1, float(hi[1]) + 1


def tone(rgb: np.ndarray, heights: np.ndarray, shade: np.ndarray) -> Image.Image:
    """The render as a plan: its colours faded towards the maps' paper, darker where the sun
    doesn't reach, transparent where nothing was drawn, with an inked edge."""
    lit = rgb.astype(np.float32)
    grey = lit.mean(axis=2, keepdims=True)
    lit = lit * 0.5 + grey * 0.5  # less saturated, like the painted maps
    out = PAPER * (1 - TONE) + lit * TONE
    sun, sky = shade[..., 0:1] / 255.0, shade[..., 1:2] / 255.0
    out *= (0.8 + 0.2 * sun) * (0.65 + 0.35 * sky)
    drawn = ~np.isnan(heights)
    alpha = np.where(drawn, 255, 0).astype(np.uint8)
    pixels = np.dstack([np.clip(out, 0, 255).astype(np.uint8), alpha])
    grown = np.asarray(Image.fromarray(alpha).filter(ImageFilter.MaxFilter(3))) > 0
    pixels[grown & ~drawn] = (*INK, 255)
    return Image.fromarray(pixels, "RGBA")


def ink_walls(image: Image.Image, triangles: np.ndarray, origin: tuple[float, float], mpp: float) -> None:
    """Inks upright triangles ([n, 3, 2] east, north) as lines on the plan."""
    draw = ImageDraw.Draw(image)
    height = image.height
    width = max(1, round(0.12 / mpp))
    xs = (triangles[..., 0] - origin[0]) / mpp
    ys = height - (triangles[..., 1] - origin[1]) / mpp
    pairs = ((0, 1), (1, 2), (0, 2))
    lengths = np.stack([np.hypot(xs[:, i] - xs[:, j], ys[:, i] - ys[:, j]) for i, j in pairs], 1)
    longest = lengths.argmax(axis=1)
    for k in np.nonzero(lengths.max(axis=1) >= 1.0)[0]:
        i, j = pairs[longest[k]]
        draw.line([(xs[k, i], ys[k, i]), (xs[k, j], ys[k, j])], fill=(*INK, 255), width=width)
