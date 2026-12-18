"""The water in caves for the 3D view, built from the routing grids (see `sotf_caves.py`).

A cave's water is drawn where its routes swim or dive: a surface at the water's height
over the grid cells with water nodes, in the pieces of the cave players can get to, with
its outline rounded off. The caves' rock is the game's own (`sotf_underground.py`).
"""
from __future__ import annotations

import numpy as np
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components

NONE = -32768
# Neighboring floors share their corners (one smooth surface) when they're within this
# of each other (decimeters): a walkable slope.
JOIN_DM = 12
# Pieces of floor smaller than this (cells) that nothing walkable joins are the tops of
# rocks, crates and the like: left out.
MIN_PIECE = 30
# Rounding of the outlines (passes of averaging with neighbors, and how far each pass
# goes).
OUTLINE_PASSES = 4
SMOOTHING = 0.5

_CORNERS = ((0, 0), (0, 1), (1, 1), (1, 0))  # (row, column) offsets, counterclockwise from above


def pieces(floors: np.ndarray, water: np.ndarray, links: list[tuple[int, int]]) -> np.ndarray:
    """Which floors (layers x rows x columns, decimeters, NONE for none) are part of the
    cave: those in a piece of at least MIN_PIECE cells, joined by walking (a step up or
    down of up to JOIN_DM between neighbors, or any into water), swimming, ropes and
    ziplines (`links`, node index pairs)."""
    layers, h, w = floors.shape
    f = floors.astype(np.int32)
    index = np.arange(f.size).reshape(f.shape)
    rows, cols = [], []
    for dr, dc in ((0, 1), (1, 0), (1, 1), (1, -1)):
        a_slice = (slice(max(0, -dr), h - max(0, dr)), slice(max(0, -dc), w - max(0, dc)))
        b_slice = (slice(max(0, dr), h + min(0, dr)), slice(max(0, dc), w + min(0, dc)))
        for la in range(layers):
            for lb in range(layers):
                a, b = f[la][a_slice], f[lb][b_slice]
                wet = water[la][a_slice] | water[lb][b_slice]
                joined = (a != NONE) & (b != NONE) & ((np.abs(b - a) <= JOIN_DM) | wet)
                rows.append(index[la][a_slice][joined])
                cols.append(index[lb][b_slice][joined])
    for a, b in links:
        rows.append(np.array([a]))
        cols.append(np.array([b]))
    r, c = np.concatenate(rows), np.concatenate(cols)
    graph = coo_matrix((np.ones(len(r), np.int8), (r, c)), shape=(f.size, f.size))
    _, label = connected_components(graph, directed=False)
    present = (f != NONE).reshape(-1)
    size = np.bincount(label, weights=present.astype(np.float64))
    return (present & (size[label] >= MIN_PIECE)).reshape(f.shape)


def _smooth(values: np.ndarray, edges: np.ndarray, moving: np.ndarray, passes: int) -> np.ndarray:
    """Moves each `moving` vertex's values toward the mean of its neighbors' (along
    `edges`, vertex index pairs), `passes` times."""
    n = len(values)
    if not len(edges) or not moving.any():
        return values
    both = np.concatenate([edges, edges[:, ::-1]])
    adjacency = coo_matrix((np.ones(len(both)), (both[:, 0], both[:, 1])), shape=(n, n)).tocsr()
    adjacency.data[:] = 1.0
    degree = np.asarray(adjacency.sum(axis=1)).reshape(-1)
    out = values.astype(np.float64)
    m = moving & (degree > 0)
    for _ in range(passes):
        mean = adjacency @ out / np.maximum(degree, 1)[:, None]
        out[m] += SMOOTHING * (mean[m] - out[m])
    return out.astype(np.float32)


def _floor_surface(f: np.ndarray, origin_x: float, origin_z: float, cell: float):
    """The floors as quads sharing corners with their neighbors within JOIN_DM: (vertex
    positions, quads as 4 vertex indices counterclockwise from above, each quad's node)."""
    layers, h, w = f.shape
    node = np.flatnonzero((f != NONE).reshape(-1))
    rest = node % (h * w)
    row, col = np.divmod(rest, w)
    height = f.reshape(-1)[node].astype(np.int64)
    # Every quad corner: the grid corner it's at, and the floor height there.
    corner_row = row[:, None] + np.array([dr for dr, _ in _CORNERS])[None]
    corner_col = col[:, None] + np.array([dc for _, dc in _CORNERS])[None]
    corner = (corner_row * (w + 1) + corner_col).reshape(-1)
    corner_h = np.repeat(height, 4)
    # At each grid corner, heights within JOIN_DM of the one below chain into one vertex.
    order = np.lexsort((corner_h, corner))
    sorted_corner, sorted_h = corner[order], corner_h[order]
    new = np.ones(len(order), bool)
    new[1:] = (sorted_corner[1:] != sorted_corner[:-1]) | (sorted_h[1:] - sorted_h[:-1] > JOIN_DM)
    vertex_of_sorted = np.cumsum(new) - 1
    vertex = np.empty(len(order), np.int64)
    vertex[order] = vertex_of_sorted
    y = np.bincount(vertex_of_sorted, weights=sorted_h) / np.bincount(vertex_of_sorted) / 10.0
    grid_corner = sorted_corner[new]
    x = origin_x + (grid_corner % (w + 1)) * cell
    z = origin_z + (grid_corner // (w + 1)) * cell
    return np.column_stack([x, y, z]).astype(np.float32), vertex.reshape(-1, 4), node


def _outline(quads: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Each quad's four sides as directed vertex pairs (counterclockwise from above), and
    whether each is on the outline (no other quad has it)."""
    sides = np.stack([quads, np.roll(quads, -1, axis=1)], axis=2).reshape(-1, 2)
    key = np.sort(sides, axis=1)
    _, inverse, counts = np.unique(key, axis=0, return_inverse=True, return_counts=True)
    return sides, counts[inverse.reshape(-1)] == 1


def water(level: np.ndarray, wet: np.ndarray, origin_x: float, origin_z: float, cell: float) -> tuple[np.ndarray, np.ndarray]:
    """The water a cave's routes swim or dive through, as surfaces: (positions,
    triangles facing up, wound as in Unity). `level`: the water's height per cell
    (meters, NaN where unknown); `wet`: the cells with water nodes."""
    cells = wet & ~np.isnan(level)
    f = np.where(cells, np.round(np.nan_to_num(level) * 10), NONE).astype(np.int32)[None]
    if not cells.any():
        return np.zeros((0, 3), np.float32), np.zeros((0, 3), np.uint32)
    positions, quads, _ = _floor_surface(f, origin_x, origin_z, cell)
    sides, outline = _outline(quads)
    on_outline = np.zeros(len(positions), bool)
    on_outline[sides[outline].reshape(-1)] = True
    xz = _smooth(positions[:, [0, 2]], sides[outline], on_outline, OUTLINE_PASSES)
    positions[:, 0], positions[:, 2] = xz[:, 0], xz[:, 1]
    return positions, np.concatenate([quads[:, [0, 3, 2]], quads[:, [0, 2, 1]]]).astype(np.uint32)
