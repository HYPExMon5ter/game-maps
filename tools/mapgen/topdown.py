"""Orthographic top-down rendering of world geometry on the GPU (moderngl, offscreen).

Geometry is added in world space (Unity: x east, y up, z north) with a material per
triangle (base color texture layer + tint + optional alpha clip). Rendering a region
yields the lit albedo color and the height (world y) of the topmost surface per pixel,
which map scripts composite with water, shadows (`TopDownRenderer.shade`) and so on.
"""
from __future__ import annotations

import functools
import math
from typing import NamedTuple

import numpy as np

TEX_SIZE = 128
# The longest shadow `TopDownRenderer.shade` looks for, in metres. Render this much beyond
# the edge of a block, or shadows stop at its border.
SHADOW_REACH = 24.0
# Towards the sun: east, up, north. Charts are lit from the north-west.
SUN = tuple(np.array([-0.45, 0.8, 0.4]) / np.linalg.norm([-0.45, 0.8, 0.4]))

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
uniform sampler2DArray u_tex;
uniform vec3 u_sun;
layout(location = 0) out vec4 out_color;
layout(location = 1) out float out_height;
void main() {
    vec4 c = v_tint;
    if (v_layer >= 0.0) c *= texture(u_tex, vec3(v_uv, v_layer), v_clip > 0.0 ? -1.0 : 0.0);
    if (v_clip > 0.0 && c.a < v_clip) discard;
    vec3 n = normalize(cross(dFdx(v_pos), dFdy(v_pos)));
    if (n.y < 0.0) n = -n;  // seen from above; meshes may be mirrored or double-sided
    float light = 0.55 + 0.55 * max(dot(n, u_sun), 0.0);
    // Leaves are flat cards at every angle: lit by their own slope they turn to noise.
    if (v_clip > 0.0) light = mix(light, 0.95, 0.65);
    out_color = vec4(c.rgb * light, 1.0);
    out_height = v_pos.y;
}
"""

# A height field painted with the game's own ground textures, as the game blends them. The
# grid has no vertex data: a vertex's number says which sample it is, a strip per row.
GROUND_VERTEX = """#version 430
""" + PROJECT + """
uniform sampler2D u_heights;
uniform vec3 u_ground;  // east and north of sample 0, samples a side
uniform vec2 u_cell;  // metres per sample, east and north
out vec3 v_pos;
void main() {
    ivec2 at = ivec2(gl_VertexID / 2, gl_InstanceID + gl_VertexID % 2);
    vec2 xz = u_ground.xy + vec2(at) * u_cell;
    v_pos = vec3(xz.x, texelFetch(u_heights, at, 0).r, xz.y);
    gl_Position = project(v_pos);
}
"""

GROUND_FRAGMENT = """#version 430
#define LAYERS %d
#define MAPS %d
in vec3 v_pos;
uniform sampler2D u_heights;
uniform sampler2DArray u_weights;
uniform sampler2DArray u_albedo;
uniform sampler2D u_holes;  // 0 where the ground has a hole, a cell between its samples each
uniform vec3 u_ground;
uniform vec2 u_cell;
uniform vec3 u_tone[LAYERS];  // map colour of a ground texture, over its average
uniform float u_repeat[LAYERS]; // metres each ground texture spans
uniform vec3 u_sun;
layout(location = 0) out vec4 out_color;
layout(location = 1) out float out_height;
float sampled(vec2 at) { return textureLod(u_heights, (at + 0.5) / u_ground.z, 0.0).r; }
void main() {
    vec2 at = (v_pos.xz - u_ground.xy) / u_cell;
    vec3 total = vec3(0.0);
    float sum = 0.0;
    for (int m = 0; m < MAPS; m++) {
        vec4 w = texture(u_weights, vec3((at + 0.5) / u_ground.z, float(m)));
        for (int c = 0; c < 4 && m * 4 + c < LAYERS; c++) {
            if (w[c] < 0.004) continue;
            int k = m * 4 + c;
            // One texture repeated every few metres shows as a grid from above. Two more
            // samples of it, turned and far larger, hide the repeat and keep its grain.
            vec2 uv = v_pos.xz / u_repeat[k];
            vec2 wide = vec2(uv.x * 0.8 - uv.y * 0.6, uv.x * 0.6 + uv.y * 0.8) * 0.23;
            vec2 broad = vec2(uv.x * 0.6 + uv.y * 0.8, uv.y * 0.6 - uv.x * 0.8) * 0.041;
            vec3 grain = texture(u_albedo, vec3(uv, float(k))).rgb * 0.4
                + texture(u_albedo, vec3(wide, float(k))).rgb * 0.35
                + texture(u_albedo, vec3(broad, float(k))).rgb * 0.25;
            float weight = pow(w[c], 1.5);
            total += grain * u_tone[k] * weight;
            sum += weight;
        }
    }
    vec3 color = total / max(sum, 1e-4);
    vec2 slope = vec2(sampled(at + vec2(1, 0)) - sampled(at - vec2(1, 0)),
                      sampled(at + vec2(0, 1)) - sampled(at - vec2(0, 1))) / (2.0 * u_cell);
    vec3 n = normalize(vec3(-slope.x, 0.8, -slope.y));
    float light = 0.42 + 0.78 * max(dot(n, u_sun), 0.0);
    out_color = vec4(clamp(color * light, 0.0, 1.0), 1.0);
    out_height = v_pos.y;
    // Whatever's under a hole shows in it; with nothing there, the ground does all the same.
    bool hole = texture(u_holes, at / (u_ground.z - 1.0)).r < 0.5;
    gl_FragDepth = hole ? 0.999 + 0.0005 * gl_FragCoord.z : gl_FragCoord.z;
}
"""


# A mesh drawn many times: its vertices stay in the mesh's own space, and each copy brings
# the rows of its 3x4 world matrix and a tint. One material for the whole mesh.
INSTANCED_VERTEX = """#version 430
""" + PROJECT + """
uniform float u_layer;
uniform float u_clip;
in vec3 in_pos;
in vec2 in_uv;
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
    v_pos = world; v_uv = in_uv; v_layer = u_layer; v_tint = in_tint; v_clip = u_clip;
}
"""


# Sun shadows and contact shading worked out from the finished height picture, so a tree, a
# wall or a cliff darkens whatever lies beside it.
SHADE_VERTEX = """#version 430
void main() { gl_Position = vec4(vec2(gl_VertexID % 2, gl_VertexID / 2) * 4.0 - 1.0, 0.0, 1.0); }
"""

SHADE_FRAGMENT = """#version 430
uniform sampler2D u_heights;
uniform sampler2D u_drawn;
uniform sampler2D u_lit;  // heights of the ground the light falls on
uniform bool u_below;     // whether that isn't what `u_heights` shows itself
uniform float u_pixel;  // metres
uniform vec3 u_sun;
layout(location = 0) out vec2 out_shade;  // sun that gets here, sky that is open
float ground(vec2 at) {
    ivec2 p = clamp(ivec2(at), ivec2(0), textureSize(u_heights, 0) - 1);
    return texelFetch(u_drawn, p, 0).a > 0.0 ? texelFetch(u_heights, p, 0).r : -1e4;
}
void main() {
    vec2 here = gl_FragCoord.xy;
    float h = u_below ? texelFetch(u_lit, ivec2(here), 0).r : ground(here);
    vec2 sunward = normalize(u_sun.xz);
    float rise = u_sun.y / length(u_sun.xz);
    float shadow = 0.0;
    for (float d = max(u_pixel * 1.5, 0.25); d < REACH; d = d * 1.035 + u_pixel * 0.5) {
        float over = ground(here + sunward * d / u_pixel) - (h + d * rise);
        shadow = max(shadow, clamp(over / (0.25 + d * 0.06), 0.0, 1.0));
    }
    float hidden = 0.0;
    for (int i = 0; i < 12; i++) {
        float turn = float(i) * 0.5235988;
        vec2 way = vec2(cos(turn), sin(turn));
        float steepest = 0.0;
        for (float d = max(u_pixel, 0.4); d < 12.0; d *= 2.0)
            steepest = max(steepest, (ground(here + way * d / u_pixel) - h) / d);
        hidden += steepest / sqrt(1.0 + steepest * steepest);
    }
    out_shade = vec2(1.0 - shadow, 1.0 - hidden / 12.0);
}
""".replace("REACH", "%.1f" % SHADOW_REACH)


class Copies(NamedTuple):
    """A mesh with one material, drawn many times."""

    vao: object
    buffer: object  # the rows of `rows` in view, filled in before each draw
    rows: np.ndarray  # [n, 16] float32: the copy's 3x4 matrix and its tint
    reach: np.ndarray  # metres from a copy's position to its farthest vertex, at most
    layer: int
    clip: float
    stands: bool


def in_context(method):
    """Runs a renderer method on that renderer's own GPU context: a script may have several."""
    @functools.wraps(method)
    def run(self, *args, **kwargs):
        with self.ctx:
            return method(self, *args, **kwargs)
    return run


class TopDownRenderer:
    def __init__(self, height_range: tuple[float, float] = (-500.0, 500.0), tex_size: int = TEX_SIZE, sun: tuple[float, float, float] = SUN):
        """`sun`: towards the sun in the world's own axes, for a world that's turned on the map
        it's drawn for (still lit from the map's north-west)."""
        import moderngl

        self.tex_size = tex_size
        self.sun = tuple(float(v) for v in sun)
        self.ctx = moderngl.create_standalone_context(require=430)
        self.prog = self.ctx.program(vertex_shader=VERTEX, fragment_shader=FRAGMENT)
        self.instanced_prog = self.ctx.program(vertex_shader=INSTANCED_VERTEX, fragment_shader=FRAGMENT)
        self.instanced: list[Copies] = []
        self.grounds: list[tuple] = []  # (program, vertex array, textures, samples a side)
        self.height_range = height_range
        self.layers: list[np.ndarray] = []
        self.layer_index: dict[object, int] = {}
        self.chunks: list[np.ndarray] = []  # structured vertex arrays
        self.index_chunks: tuple[list[np.ndarray], list[np.ndarray]] = ([], [])  # of the ground, of what stands on it
        self.vertex_total = 0
        self.vao = None
        self._shade = None  # (program, vertex array)
        self._fbo_cache: tuple[tuple[int, int], object, object, object, object] | None = None

    DTYPE = np.dtype([("pos", "f4", 3), ("uv", "f4", 2), ("layer", "f4"), ("tint", "f4", 4), ("clip", "f4")])

    def texture_layer(self, key, rgba: np.ndarray | None) -> int:
        """Registers a texture (`tex_size` square RGBA uint8, row 0 is v = 0) once per key;
        -1 if none."""
        if key in self.layer_index:
            return self.layer_index[key]
        if rgba is None:
            self.layer_index[key] = -1
            return -1
        self.layer_index[key] = len(self.layers)
        self.layers.append(rgba)
        return self.layer_index[key]

    def add(self, positions: np.ndarray, uv: np.ndarray | None, triangles: np.ndarray, layer: int, tint, clip: float | None,
            stands: bool = False):
        """Adds triangles (indices into `positions`, world space) with one material. What
        `stands` on the ground is left out of a bare picture (see `render`)."""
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
        self.index_chunks[stands].append(remapped.astype(np.uint32) + np.uint32(self.vertex_total))
        self.vertex_total += len(used)

    @in_context
    def add_ground(self, heights: np.ndarray, origin: tuple[float, float], cell: float | tuple[float, float], weights: np.ndarray,
                   albedo: np.ndarray, tones: np.ndarray, repeat: float | np.ndarray, holes: np.ndarray | None = None):
        """Adds a terrain: `heights` (row 0 = min north, metres) every `cell` metres (one for
        both ways, or east's and north's) from `origin` (east, north), blended from the `albedo` textures ([k, side, side, 3]) by
        `weights` ([ceil(k / 4), side, side, 4], the same way up as the heights). Each
        texture is multiplied by its `tones` colour and repeats every `repeat` metres (one
        for all, or one each). `holes` (one less a side than the heights, the same way up) is
        false where the ground has a hole."""
        n, layers, maps = heights.shape[0], len(albedo), len(weights)
        program = self.ctx.program(vertex_shader=GROUND_VERTEX, fragment_shader=GROUND_FRAGMENT % (layers, maps))
        height_map = self.ctx.texture((n, n), 1, np.ascontiguousarray(heights, dtype="f4"), dtype="f4")
        height_map.repeat_x = height_map.repeat_y = False
        weight_maps = self.ctx.texture_array((weights.shape[2], weights.shape[1], maps), 4, np.ascontiguousarray(weights))
        weight_maps.repeat_x = weight_maps.repeat_y = False
        textures = self.ctx.texture_array((albedo.shape[2], albedo.shape[1], layers), 3, np.ascontiguousarray(albedo), alignment=1)
        textures.build_mipmaps()
        textures.anisotropy = 8.0
        solid = np.full((1, 1), 255, np.uint8) if holes is None else holes.astype(np.uint8) * 255
        hole_map = self.ctx.texture(solid.shape[::-1], 1, np.ascontiguousarray(solid), alignment=1)
        hole_map.filter = (self.ctx.NEAREST, self.ctx.NEAREST)
        hole_map.repeat_x = hole_map.repeat_y = False
        program["u_heights"].value, program["u_weights"].value, program["u_albedo"].value, program["u_holes"].value = 0, 1, 2, 3
        program["u_ground"].value = (*origin, float(n))
        program["u_cell"].value = tuple(float(c) for c in np.broadcast_to(cell, 2))
        program["u_tone"].write(np.ascontiguousarray(tones, dtype="f4"))
        program["u_repeat"].write(np.ascontiguousarray(np.broadcast_to(np.asarray(repeat, dtype="f4"), (layers,))))
        self.grounds.append((program, self.ctx.vertex_array(program, []), (height_map, weight_maps, textures, hole_map), n))

    @in_context
    def add_instanced(self, positions: np.ndarray, triangles: np.ndarray, matrices: np.ndarray, tints: np.ndarray,
                      uv: np.ndarray | None = None, layer: int = -1, clip: float | None = None, stands: bool = False):
        """Adds a mesh drawn once per row of `matrices` ([n, 3, 4]: a copy's vertex is
        `matrix @ [x, y, z, 1]`, in world space), each copy with its RGBA `tints` row and
        the one material. For worlds built from thousands of copies of the same rocks.
        `stands`: see `add`."""
        if len(triangles) == 0 or len(matrices) == 0:
            return
        vertices = np.zeros((len(positions), 5), dtype="f4")
        vertices[:, :3] = positions
        if uv is not None:
            vertices[:, 3:] = uv
        vbo = self.ctx.buffer(vertices)
        ibo = self.ctx.buffer(np.ascontiguousarray(triangles, dtype="u4"))
        per_copy = np.concatenate([np.asarray(matrices, dtype="f4").reshape(len(matrices), 12), np.asarray(tints, dtype="f4").reshape(len(matrices), 4)], axis=1)
        buffer = self.ctx.buffer(reserve=per_copy.nbytes)
        vao = self.ctx.vertex_array(
            self.instanced_prog,
            [(vbo, "3f 2f", "in_pos", "in_uv"), (buffer, "4f 4f 4f 4f /i", "in_row0", "in_row1", "in_row2", "in_tint")],
            ibo,
            index_element_size=4,
        )
        # How far a copy can reach from its own position, to draw only those in view.
        reach = np.linalg.norm(positions[np.unique(triangles)], axis=1).max() * np.linalg.norm(per_copy[:, :12].reshape(-1, 3, 4)[:, :, :3], axis=(1, 2))
        self.instanced.append(Copies(vao, buffer, per_copy, reach, layer, clip or 0.0, stands))

    @in_context
    def build(self):
        verts = np.concatenate(self.chunks) if self.chunks else np.zeros(1, self.DTYPE)
        # The ground's triangles come first, so a bare picture is the start of the list.
        ground, standing = self.index_chunks
        self.ground_indices = sum(len(chunk) for chunk in ground)
        indices = np.concatenate([*ground, *standing]) if ground or standing else np.zeros(3, np.uint32)
        self.chunks, self.index_chunks = [], ([], [])
        self.vertex_count, self.triangle_count = len(verts), len(indices) // 3
        vbo = self.ctx.buffer(np.ascontiguousarray(verts))
        ibo = self.ctx.buffer(np.ascontiguousarray(indices, dtype="u4"))
        del verts, indices
        self.vao = self.ctx.vertex_array(
            self.prog, [(vbo, "3f 2f 1f 4f 1f", "in_pos", "in_uv", "in_layer", "in_tint", "in_clip")], ibo, index_element_size=4
        )
        n = max(1, len(self.layers))
        side = self.tex_size
        tex = self.ctx.texture_array((side, side, n), 4, np.ascontiguousarray(np.stack(self.layers)) if self.layers else bytes(side * side * 4))
        self.layers = []
        tex.build_mipmaps()
        tex.repeat_x = tex.repeat_y = True
        self.tex = tex
        for prog in self._programs():
            prog["u_sun"].value = self.sun
            prog["u_height"].value = self.height_range

    def _programs(self):
        return (self.prog, self.instanced_prog, *(ground[0] for ground in self.grounds))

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
        if getattr(self, "ctx", None) is not None:
            self._release_contents()
            self.ctx.release()
            self.ctx = None

    @in_context
    def _release_contents(self) -> None:
        if self._fbo_cache is not None:
            for r in self._fbo_cache[1:]:
                r.release()
            self._fbo_cache = None
        for copies in self.instanced:
            copies.vao.release()
            copies.buffer.release()
        self.instanced.clear()
        for _, vao, textures, _ in self.grounds:
            for r in (vao, *textures):
                r.release()
        self.grounds.clear()
        if self.vao is not None:
            self.vao.release()
            self.vao = None
        if getattr(self, "tex", None) is not None:
            self.tex.release()
            self.tex = None

    @in_context
    def render(self, min_east: float, min_north: float, width: float, height: float, px: int, py: int,
               *, tilt: float = 0.0, center_y: float = 0.0, bare: bool = False):
        """Renders the world rectangle into (color RGB uint8 [py, px, 3] with row 0 at
        max north, height float32 [py, px] with NaN where nothing was drawn).
        Tilt rotates a preview about the east axis in degrees. Heights stay in world space.
        `bare` leaves out what was added as standing on the ground: the 3D view puts the
        real models there."""
        ctx = self.ctx
        fbo, color, heights, _ = self._fbo(px, py)
        fbo.use()
        fbo.clear(0.0, 0.0, 0.0, 0.0, depth=1.0)
        ctx.enable(ctx.DEPTH_TEST)
        ctx.disable(ctx.CULL_FACE)
        view = (min_east, min_north, 1.0 / width, 1.0 / height)
        angle = math.radians(tilt)
        for prog in self._programs():
            prog["u_tilt"].value = (math.cos(angle), math.sin(angle), center_y)
            prog["u_view"].value = view
        for _, vao, textures, samples in self.grounds:
            for unit, tex in enumerate(textures):
                tex.use(unit)
            vao.render(ctx.TRIANGLE_STRIP, vertices=samples * 2, instances=samples - 1)
        self.tex.use(0)
        self.prog["u_tex"].value = 0
        if not bare:
            self.vao.render()
        elif self.ground_indices:
            self.vao.render(vertices=self.ground_indices)
        if self.instanced:
            self.instanced_prog["u_tex"].value = 0
        for copies in self.instanced:
            if bare and copies.stands:
                continue
            rows = copies.rows
            if not tilt:
                east, north, reach = rows[:, 3], rows[:, 11], copies.reach
                rows = rows[(east > min_east - reach) & (east < min_east + width + reach)
                            & (north > min_north - reach) & (north < min_north + height + reach)]
            if not len(rows):
                continue
            copies.buffer.orphan()
            copies.buffer.write(np.ascontiguousarray(rows))
            self.instanced_prog["u_layer"].value = float(copies.layer)
            self.instanced_prog["u_clip"].value = copies.clip
            copies.vao.render(instances=len(rows))
        rgba = np.frombuffer(color.read(), dtype=np.uint8).reshape(py, px, 4)[::-1]
        h = np.frombuffer(heights.read(), dtype=np.float32).reshape(py, px)[::-1].copy()
        h[rgba[..., 3] == 0] = np.nan
        self._pixel = width / px
        return rgba[..., :3].copy(), h

    @in_context
    def shade(self, surface: np.ndarray | None = None) -> np.ndarray:
        """Light over the last rendered picture, uint8 [py, px, 2] in its orientation: how
        much sun reaches each pixel, and how much open sky it sees. With `surface`, the
        heights of a bare picture of the same place, it's the light on that ground, in the
        shadow of everything in the last picture."""
        ctx = self.ctx
        (px, py), _, color, heights, _ = self._fbo_cache
        if self._shade is None:
            program = ctx.program(vertex_shader=SHADE_VERTEX, fragment_shader=SHADE_FRAGMENT)
            self._shade = (program, ctx.vertex_array(program, []))
        program, vao = self._shade
        target = ctx.texture((px, py), 2, alignment=1)
        fbo = ctx.framebuffer([target])
        fbo.use()
        ctx.disable(ctx.DEPTH_TEST)
        heights.use(0)
        color.use(1)
        lit = heights
        if surface is not None:
            lit = ctx.texture((px, py), 1, np.ascontiguousarray(np.nan_to_num(surface[::-1], nan=-1e4), dtype="f4"), dtype="f4")
        lit.use(2)
        program["u_heights"].value, program["u_drawn"].value, program["u_lit"].value = 0, 1, 2
        program["u_below"].value = surface is not None
        program["u_pixel"].value = self._pixel
        program["u_sun"].value = self.sun
        vao.render(ctx.TRIANGLES, vertices=3)
        out = np.frombuffer(target.read(alignment=1), dtype=np.uint8).reshape(py, px, 2)[::-1].copy()
        fbo.release()
        target.release()
        if lit is not heights:
            lit.release()
        return out
