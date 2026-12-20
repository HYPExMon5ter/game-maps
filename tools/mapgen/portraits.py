"""Pictures of a Unity game's creatures, drawn from the game's own models.

For creatures the game has no picture of. A model is posed by its bones the way its prefab
has them and seen a little from the side and above, on a transparent background.
"""
from __future__ import annotations

from dataclasses import dataclass

import numpy as np
from PIL import Image

from icons import trim_icon
from topdown import TopDownRenderer
from unity_world import Assets, Hierarchy, MeshData, collect_renderers, lod_excluded_renderers, read_material, read_mesh, read_skin, read_texture_rgba

# Pixels a side of a portrait, and of the picture it's shrunk from.
SIDE = 128
CANVAS = 1024
TEXTURE = 1024
# How much lighter than in the game: a badge is small and its background dark.
GAIN = 1.25


@dataclass(frozen=True)
class View:
    """Where a creature is seen from, in degrees from straight ahead, and how much of it."""

    yaw: float = 40.0
    pitch: float = 12.0
    # The share of its height that's shown, from the top: a person's is their head and shoulders.
    top: float = 1.0
    # The share of its length that's shown, from the front: a snake's is its head.
    front: float = 1.0


WHOLE = View()
BUST = View(yaw=25.0, pitch=4.0, top=0.19)


def seen_from(points: np.ndarray, view: View) -> np.ndarray:
    """Points of a model (Unity: y up, facing z) as the top-down renderer takes them: east
    is the picture's right, north its top, and up is towards the viewer."""
    yaw, pitch = np.radians(view.yaw), np.radians(view.pitch)
    viewer = np.array([np.sin(yaw) * np.cos(pitch), np.sin(pitch), np.cos(yaw) * np.cos(pitch)])
    right = np.cross([0.0, 1.0, 0.0], -viewer)
    right /= np.linalg.norm(right)
    up = np.cross(-viewer, right)
    return points @ np.stack([right, viewer, up], axis=1)


def posed(assets: Assets, h: Hierarchy, tid: int, renderer: dict, mesh: tuple[str, int], data: MeshData,
          unbound: np.ndarray | None = None) -> np.ndarray:
    """Where the vertices of `tid`'s skinned mesh are with its bones as they stand in the prefab.
    One whose bones are only made in the game is where `tid` is, or as the model has it
    from `unbound` (the prefab's root): a mesh hung on a bone its animation turns comes out
    on its side where it is."""
    skin = read_skin(assets, mesh)
    if skin is None or not renderer["m_Bones"]:  # its bones are only made in the game
        at = h.world(tid) if unbound is None else unbound
        return data.positions @ at[:3, :3].T + at[:3, 3]
    weights, indices, bind = skin
    indices = np.minimum(indices, len(bind) - 1)
    matrices, known = np.zeros((len(bind), 4, 4)), np.zeros(len(bind), dtype=bool)
    for i, (bone, rest) in enumerate(zip(renderer["m_Bones"], bind)):
        ref = assets.resolve(h.key, bone)
        if ref and ref[1] in h.nodes:
            matrices[i], known[i] = h.world(ref[1]) @ rest, True
    # The bones that are there take the part of one that isn't.
    weights = np.where(known[indices], weights, 0.0)
    weights = weights / np.maximum(weights.sum(axis=1, keepdims=True), 1e-6)
    points = np.concatenate([data.positions, np.ones((len(data.positions), 1))], axis=1)
    return sum(np.einsum("nij,nj->ni", matrices[indices[:, k]], points)[:, :3] * weights[:, k : k + 1] for k in range(weights.shape[1]))


def model(assets: Assets, h: Hierarchy, tid: int, skip: tuple[str, ...] = (), as_modelled: bool = False
          ) -> list[tuple[np.ndarray, np.ndarray | None, np.ndarray, tuple[str, int] | None]]:
    """(positions, uv, triangles, material) of each part of the model below `tid` that
    shows, but for objects and materials whose name starts with one of `skip`. `as_modelled`:
    skinned meshes whose bones the game makes are as the model has them (`posed`)."""
    hidden = lod_excluded_renderers(h, tid)
    # Which way the prefab itself was left facing means nothing.
    turn = h.world(tid)[:3, :3]
    turn = turn / np.linalg.norm(turn, axis=0)
    parts = []

    def add(positions, data, submeshes, materials):
        for i, triangles in enumerate(submeshes):
            material = materials[min(i, len(materials) - 1)] if materials else None
            if len(triangles) and not (skip and material and assets.tt(material)["m_Name"].startswith(skip)):
                parts.append((positions @ turn, data.uv, triangles, material))

    for t in h.descendants(tid, active_only=True):
        node = h.nodes[t]
        renderer_id = next((cid for name, cid in node.components if name == "SkinnedMeshRenderer"), None)
        if renderer_id is None or (h.key, renderer_id) in hidden or (skip and node.name.startswith(skip)):
            continue
        renderer = assets.tt((h.key, renderer_id))
        mesh = assets.resolve(h.key, renderer["m_Mesh"])
        data = read_mesh(assets, mesh) if mesh and renderer.get("m_Enabled", 1) else None
        if data:
            unbound = h.world(tid) if as_modelled else None
            add(posed(assets, h, t, renderer, mesh, data, unbound), data, data.submeshes, [assets.resolve(h.key, m) for m in renderer["m_Materials"]])
    for renderer in collect_renderers(h, tid):
        data = None if skip and renderer.path.rpartition("/")[2].startswith(skip) else read_mesh(assets, renderer.mesh)
        if data:
            positions, submeshes = renderer.geometry(data)
            add(positions, data, submeshes, renderer.materials)
    return parts


def portrait(assets: Assets, h: Hierarchy, tid: int, view: View = WHOLE, skip: tuple[str, ...] = (), as_modelled: bool = False) -> Image.Image:
    """The creature whose prefab is `tid`, as an icon (`model` says what `as_modelled` is)."""
    parts = model(assets, h, tid, skip, as_modelled)
    if not parts:
        raise ValueError(f"nothing to draw for {h.path(tid)}")
    renderer = TopDownRenderer(tex_size=TEXTURE)
    try:
        corners = []
        for positions, uv, triangles, material in parts:
            layer, tint, clip = -1, (0.6, 0.6, 0.6, 1.0), None
            if material is not None:
                info = read_material(assets, material)
                if info.transparent and info.alpha_clip is None:
                    continue
                tint, clip = info.color, info.alpha_clip
                if info.texture:
                    layer = renderer.texture_layer(info.texture, read_texture_rgba(assets, info.texture, TEXTURE))
                if uv is not None:
                    sx, sy, ox, oy = info.tiling
                    uv = uv * np.array([sx, sy], np.float32) + np.array([ox, oy], np.float32)
            placed = seen_from(positions, view)
            renderer.add(placed, uv, triangles, layer, tint, clip)
            used = np.unique(triangles)
            corners.append((positions[used], placed[used]))
        if not corners:
            raise ValueError(f"nothing to draw for {h.path(tid)}")
        points, placed = (np.concatenate(c) for c in zip(*corners))
        low, high = points.min(axis=0), points.max(axis=0)
        shown = placed[(points[:, 1] >= high[1] - (high[1] - low[1]) * view.top) & (points[:, 2] >= high[2] - (high[2] - low[2]) * view.front)]
        # A person's arms reach out to the sides: only the middle of a bust is kept.
        low, high = shown.min(axis=0), shown.max(axis=0)
        side = (high[2] - low[2]) if view.top < 1 else max(high[0] - low[0], high[2] - low[2])
        center = (float(np.median(shown[:, 0])) if view.top < 1 else (low[0] + high[0]) / 2, (low[2] + high[2]) / 2)
        renderer.height_range = (float(placed[:, 1].min()) - 1, float(placed[:, 1].max()) + 1)
        renderer.build()
        rgb, depth = renderer.render(center[0] - side / 2, center[1] - side / 2, side, side, CANVAS, CANVAS)
    finally:
        renderer.release()
    alpha = np.where(np.isnan(depth), 0, 255).astype(np.uint8)
    colors = np.clip(rgb.astype(np.float32) * GAIN, 0, 255).astype(np.uint8)
    picture = trim_icon(Image.fromarray(np.dstack([colors, alpha]), "RGBA"))
    # `RGBa`: shrinking mustn't mix the background's black into the outline.
    return picture.convert("RGBa").resize((SIDE, SIDE), Image.LANCZOS).convert("RGBA")
