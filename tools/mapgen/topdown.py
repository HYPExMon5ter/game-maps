"""Orthographic top-down rendering of world geometry on the GPU (moderngl, offscreen).

Geometry is added in world space (Unity: x east, y up, z north) with a material per
triangle (base color texture layer + tint + optional alpha clip). Rendering a region
yields the lit albedo color and the height (world y) of the topmost surface per pixel,
which map scripts composite with water, hillshade and so on.
"""
from __future__ import annotations

import math

import numpy as np

TEX_SIZE = 128

PROJECT = """
uniform vec4 u_view;  // min east, min north, 1/width, 1/height
uniform vec2 u_height;
uniform vec3 u_tilt;  // cosine, sine, height at the centre of an oblique view
vec4 project(vec3 world) {
    vec2 ndc = (world.xz - u_view.xy) * u_view.zw * 2.0 - 1.0;
    float elevation = world.y;
    if (u_tilt.y != 0.0) {
        vec2 offset = world.zy - vec2(u_view.y + 0.5 / u_view.w, u_tilt.z);
        ndc.y = dot(offset, u_tilt.xy) * u_view.w * 2.0;
        elevation = dot(offset, vec2(-u_tilt.y, u_tilt.x)) + u_tilt.z;
    }
    float d = 1.0 - (elevation - u_height.x) / (u_height.y - u_height.x) * 2.0;
    return vec4(ndc, clamp(d, -1.0, 1.0), 1.0);
}
"""

VERTEX = """#version 430
""" + PROJECT + """
in vec3 in_pos;
in vec2 in_uv;
in float in_layer;
in vec4 in_tint;
in float in_clip;
out vec3 v_pos;
out vec2 v_uv;
flat out float v_layer;
flat out vec4 v_tint;
flat out float v_clip;
void main() {
    gl_Position = project(in_pos);
    v_pos = in_pos; v_uv = in_uv; v_layer = in_layer; v_tint = in_tint; v_clip = in_clip;
}
"""

FRAGMENT = """
#version 430
in vec3 v_pos;
in vec2 v_uv;
flat in float v_layer;
flat in vec4 v_tint;
flat in float v_clip;
#ifdef SINGLE_TEXTURE
uniform sampler2D u_tex;
#else
uniform sampler2DArray u_tex;
#endif
uniform vec3 u_sun;
layout(location = 0) out vec4 out_color;
layout(location = 1) out float out_height;
void main() {
    vec4 c = v_tint;
#ifdef SINGLE_TEXTURE
    c *= texture(u_tex, v_uv);
#else
    if (v_layer >= 0.0) c *= texture(u_tex, vec3(v_uv, v_layer));
#endif
    if (v_clip > 0.0 && c.a < v_clip) discard;
    vec3 n = normalize(cross(dFdx(v_pos), dFdy(v_pos)));
    if (n.y < 0.0) n = -n;  // seen from above; meshes may be mirrored or double-sided
    float light = 0.55 + 0.55 * max(dot(n, u_sun), 0.0);
    out_color = vec4(c.rgb * light, 1.0);
    out_height = v_pos.y;
}
"""


# A mesh drawn many times: its vertices stay in the mesh's own space, and each copy brings
# the rows of its 3x4 world matrix and a tint. No texture.
INSTANCED_VERTEX = """#version 430
""" + PROJECT + """
in vec3 in_pos;
in vec4 in_row0;
in vec4 in_row1;
in vec4 in_row2;
in vec4 in_tint;
out vec3 v_pos;
out vec2 v_uv;
flat out float v_layer;
flat out vec4 v_tint;
flat out float v_clip;
void main() {
    vec4 p = vec4(in_pos, 1.0);
    vec3 world = vec3(dot(in_row0, p), dot(in_row1, p), dot(in_row2, p));
    gl_Position = project(world);
    v_pos = world; v_uv = vec2(0.0); v_layer = -1.0; v_tint = in_tint; v_clip = 0.0;
}
"""


class TopDownRenderer:
    def __init__(self, height_range: tuple[float, float] = (-500.0, 500.0)):
        import moderngl

        self.ctx = moderngl.create_standalone_context(require=430)
        self.prog = self.ctx.program(vertex_shader=VERTEX, fragment_shader=FRAGMENT)
        single = FRAGMENT.replace("#version 430", "#version 430\n#define SINGLE_TEXTURE", 1)
        self.single_prog = self.ctx.program(vertex_shader=VERTEX, fragment_shader=single)
        self.instanced_prog = self.ctx.program(vertex_shader=INSTANCED_VERTEX, fragment_shader=FRAGMENT)
        self.instanced: list[tuple[object, int]] = []  # (vao, copies)
        self.height_range = height_range
        self.layers: list[np.ndarray] = []
        self.layer_index: dict[object, int] = {}
        self.chunks: list[np.ndarray] = []  # structured vertex arrays
        self.index_chunks: list[np.ndarray] = []
        self.vertex_total = 0
        self.textured: list[tuple[object, object]] = []  # (vao, texture) with their own image
        self.vao = None
        self._fbo_cache: tuple[tuple[int, int], object, object, object, object] | None = None

    DTYPE = np.dtype([("pos", "f4", 3), ("uv", "f4", 2), ("layer", "f4"), ("tint", "f4", 4), ("clip", "f4")])

    def texture_layer(self, key, rgba: np.ndarray | None) -> int:
        """Registers a texture (TEX_SIZE square RGBA uint8) once per key; -1 if none."""
        if key in self.layer_index:
            return self.layer_index[key]
        if rgba is None:
            self.layer_index[key] = -1
            return -1
        self.layer_index[key] = len(self.layers)
        self.layers.append(rgba)
        return self.layer_index[key]

    def add(self, positions: np.ndarray, uv: np.ndarray | None, triangles: np.ndarray, layer: int, tint, clip: float | None):
        """Adds triangles (indices into `positions`, world space) with one material."""
        if len(triangles) == 0:
            return
        used, remapped = np.unique(triangles.reshape(-1), return_inverse=True)
        v = np.empty(len(used), dtype=self.DTYPE)
        v["pos"] = positions[used]
        v["uv"] = uv[used] if uv is not None else 0.0
        v["layer"] = layer
        v["tint"] = tint
        v["clip"] = clip or 0.0
        self.chunks.append(v)
        self.index_chunks.append(remapped.astype(np.uint32) + np.uint32(self.vertex_total))
        self.vertex_total += len(used)

    def add_textured(self, positions: np.ndarray, uv: np.ndarray, triangles: np.ndarray, rgba: np.ndarray):
        """Adds a mesh with its own (large) RGBA texture, e.g. a terrain's color map.
        Row 0 of `rgba` is v = 0."""
        v = np.empty(len(positions), dtype=self.DTYPE)
        v["pos"], v["uv"], v["layer"], v["tint"], v["clip"] = positions, uv, 0.0, 1.0, 0.0
        vbo = self.ctx.buffer(np.ascontiguousarray(v))
        ibo = self.ctx.buffer(np.ascontiguousarray(triangles, dtype="u4"))
        # `in_layer` is unused (compiled out) with a single texture; skip its bytes.
        vao = self.ctx.vertex_array(self.single_prog, [(vbo, "3f 2f 4x 4f 1f", "in_pos", "in_uv", "in_tint", "in_clip")], ibo, index_element_size=4)
        h, w = rgba.shape[:2]
        tex = self.ctx.texture((w, h), 4, np.ascontiguousarray(rgba))
        tex.build_mipmaps()
        self.textured.append((vao, tex))

    def add_instanced(self, positions: np.ndarray, triangles: np.ndarray, matrices: np.ndarray, tints: np.ndarray):
        """Adds a mesh drawn once per row of `matrices` ([n, 3, 4]: a copy's vertex is
        `matrix @ [x, y, z, 1]`, in world space), each copy with its RGBA `tints` row.
        For worlds built from thousands of copies of the same rocks."""
        if len(triangles) == 0 or len(matrices) == 0:
            return
        vbo = self.ctx.buffer(np.ascontiguousarray(positions, dtype="f4"))
        ibo = self.ctx.buffer(np.ascontiguousarray(triangles, dtype="u4"))
        per_copy = np.concatenate([np.asarray(matrices, dtype="f4").reshape(len(matrices), 12), np.asarray(tints, dtype="f4").reshape(len(matrices), 4)], axis=1)
        copies = self.ctx.buffer(np.ascontiguousarray(per_copy))
        vao = self.ctx.vertex_array(
            self.instanced_prog,
            [(vbo, "3f", "in_pos"), (copies, "4f 4f 4f 4f /i", "in_row0", "in_row1", "in_row2", "in_tint")],
            ibo,
            index_element_size=4,
        )
        self.instanced.append((vao, len(matrices)))

    def build(self):
        verts = np.concatenate(self.chunks) if self.chunks else np.zeros(1, self.DTYPE)
        indices = np.concatenate(self.index_chunks) if self.index_chunks else np.zeros(3, np.uint32)
        self.chunks, self.index_chunks = [], []
        self.vertex_count, self.triangle_count = len(verts), len(indices) // 3
        vbo = self.ctx.buffer(np.ascontiguousarray(verts))
        ibo = self.ctx.buffer(np.ascontiguousarray(indices, dtype="u4"))
        del verts, indices
        self.vao = self.ctx.vertex_array(
            self.prog, [(vbo, "3f 2f 1f 4f 1f", "in_pos", "in_uv", "in_layer", "in_tint", "in_clip")], ibo, index_element_size=4
        )
        n = max(1, len(self.layers))
        tex = self.ctx.texture_array((TEX_SIZE, TEX_SIZE, n), 4, np.ascontiguousarray(np.stack(self.layers)) if self.layers else bytes(TEX_SIZE * TEX_SIZE * 4))
        tex.build_mipmaps()
        tex.repeat_x = tex.repeat_y = True
        self.tex = tex
        sun = np.array([-0.45, 0.8, 0.4])
        for prog in (self.prog, self.single_prog, self.instanced_prog):
            prog["u_sun"].value = tuple(sun / np.linalg.norm(sun))
            prog["u_height"].value = self.height_range

    def _fbo(self, px: int, py: int):
        if self._fbo_cache is not None and self._fbo_cache[0] == (px, py):
            return self._fbo_cache[1:]
        if self._fbo_cache is not None:
            for r in self._fbo_cache[1:]:
                r.release()
        color = self.ctx.texture((px, py), 4)
        heights = self.ctx.texture((px, py), 1, dtype="f4")
        depth = self.ctx.depth_texture((px, py))
        fbo = self.ctx.framebuffer([color, heights], depth)
        self._fbo_cache = ((px, py), fbo, color, heights, depth)
        return fbo, color, heights, depth

    def release(self) -> None:
        if self._fbo_cache is not None:
            for r in self._fbo_cache[1:]:
                r.release()
            self._fbo_cache = None
        for vao, tex in self.textured:
            vao.release()
            tex.release()
        self.textured.clear()
        for vao, _ in self.instanced:
            vao.release()
        self.instanced.clear()
        if self.vao is not None:
            self.vao.release()
            self.vao = None
        if getattr(self, "tex", None) is not None:
            self.tex.release()
            self.tex = None
        if getattr(self, "ctx", None) is not None:
            self.ctx.release()
            self.ctx = None

    def render(self, min_east: float, min_north: float, width: float, height: float, px: int, py: int,
               *, tilt: float = 0.0, center_y: float = 0.0):
        """Renders the world rectangle into (color RGB uint8 [py, px, 3] with row 0 at
        max north, height float32 [py, px] with NaN where nothing was drawn).
        Tilt rotates a preview about the east axis in degrees. Heights stay in world space."""
        ctx = self.ctx
        fbo, color, heights, _ = self._fbo(px, py)
        fbo.use()
        fbo.clear(0.0, 0.0, 0.0, 0.0, depth=1.0)
        ctx.enable(ctx.DEPTH_TEST)
        ctx.disable(ctx.CULL_FACE)
        view = (min_east, min_north, 1.0 / width, 1.0 / height)
        angle = math.radians(tilt)
        for prog in (self.prog, self.single_prog, self.instanced_prog):
            prog["u_tilt"].value = (math.cos(angle), math.sin(angle), center_y)
        self.single_prog["u_view"].value = view
        self.single_prog["u_tex"].value = 0
        for vao, tex in self.textured:
            tex.use(0)
            vao.render()
        self.tex.use(0)
        self.prog["u_tex"].value = 0
        self.prog["u_view"].value = view
        self.vao.render()
        self.instanced_prog["u_view"].value = view
        for vao, copies in self.instanced:
            vao.render(instances=copies)
        rgba = np.frombuffer(color.read(), dtype=np.uint8).reshape(py, px, 4)[::-1]
        h = np.frombuffer(heights.read(), dtype=np.float32).reshape(py, px)[::-1].copy()
        h[rgba[..., 3] == 0] = np.nan
        return rgba[..., :3].copy(), h
