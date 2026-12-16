// The game's own models, standing on the ground of the 3D surface view: a MapLibre custom
// layer that shares the terrain's depth, so hills hide what's behind them and the other way
// round. The data is packed by `scripts/pack-models.ts` (see `lib/objects3d.ts`).
//
// A model is drawn in one go for all its copies in view. Which those are, and at which level
// of detail, is worked out here, and only when the camera has moved.

import type { CustomLayerInterface, CustomRenderMethodInput, Map as MlMap } from 'maplibre-gl'
import { CLOUD_COLOR } from '../lib/clouds'
import { logUiError } from '../lib/errors'
import { changedCells, isExplored, type CellRect, type Fog } from '../lib/fog'
import { gameAssetUrl } from '../lib/map3d'
import type { ObjectsInfo, ObjectsLook } from '../lib/objects3d'
import type { ObjectsReply, ObjectsRequest } from '../lib/objects3d.worker'
import { COPIES_PER_ROW, NORMAL_OFFSET, UV_STEPS, VERTEX_BYTES, type MeshPart, type Unpacked } from '../lib/objects3d'
import type { Projection } from '../lib/projection'
import { CopyChooser, worldToClip, type TerrainScale, type View } from '../lib/cull3d'
import { FOG_SHADE } from './style'

export const MODELS_LAYER = 'models'

/** How long a frame may take over sending the models to the graphics card (milliseconds). */
const UPLOAD_MS = 4
/** Most bytes sent in one go: the clock is looked at in between. */
const UPLOAD_SLICE = 1024 * 1024
/** Steps of height colours in the texture `look.ramp` is turned into. */
const RAMP_STEPS = 512

/** How far a surface may be off on screen (pixels) for a level of detail to do. */
const ERROR = 1.2

const VERTEX = `#version 300 es
precision highp float;
precision highp int;
uniform mat4 u_clip;
uniform highp sampler2D u_copies;
uniform highp sampler2D u_materials;
uniform vec3 u_min;
uniform vec3 u_span;
uniform vec2 u_grow; // pixels a metre spans at a distance of 1, and the model's size
layout(location = 0) in vec3 a_pos;
layout(location = 1) in uint a_material;
layout(location = 2) in vec2 a_uv;
layout(location = 3) in uint a_copy;
layout(location = 4) in vec2 a_normal;
out vec3 v_world;
out vec3 v_normal;
out vec2 v_uv;
flat out vec4 v_tint;
flat out vec3 v_surface;
flat out float v_side;
out float v_open;
void main() {
  ivec2 at = ivec2(int(a_copy % ${COPIES_PER_ROW}u) * 3, int(a_copy / ${COPIES_PER_ROW}u));
  vec4 row0 = texelFetch(u_copies, at, 0);
  vec4 row1 = texelFetch(u_copies, at + ivec2(1, 0), 0);
  vec4 row2 = texelFetch(u_copies, at + ivec2(2, 0), 0);
  v_side = dot(row0.xyz, cross(row1.xyz, row2.xyz));
  vec4 p = vec4(u_min + a_pos * u_span, 1.0);
  vec3 stretch = row0.xyz * row0.xyz + row1.xyz * row1.xyz + row2.xyz * row2.xyz;
  vec3 n = vec3(a_normal, 1.0 - abs(a_normal.x) - abs(a_normal.y));
  n.xy += mix(vec2(1.0), vec2(-1.0), greaterThanEqual(n.xy, vec2(0.0))) * max(-n.z, 0.0);
  // Normals lean the other way where a copy is stretched.
  n /= max(stretch, vec3(1e-12));
  v_normal = normalize(vec3(dot(row0.xyz, n), dot(row1.xyz, n), dot(row2.xyz, n)));
  v_open = 1.0;
  if (u_grow.y > 0.0) {
    v_open = mix(0.5, 1.15, a_pos.y);
    // Copies rise out of the ground picture as they come near, rather than appear at once.
    float size = u_grow.y * sqrt(max(stretch.x, max(stretch.y, stretch.z)));
    float w = (u_clip * vec4(row0.w, row1.w, row2.w, 1.0)).w;
    p.xyz *= clamp((size * u_grow.x / max(w, 1e-9) - SMALLEST) / (FULL - SMALLEST), 0.05, 1.0);
  }
  v_world = vec3(dot(row0, p), dot(row1, p), dot(row2, p));
  v_uv = a_uv * (1.0 / ${UV_STEPS}.0);
  int m = int(a_material) * 2;
  v_tint = texelFetch(u_materials, ivec2(m % 1024, m / 1024), 0);
  v_surface = texelFetch(u_materials, ivec2(m % 1024 + 1, m / 1024), 0).xyz;
  gl_Position = u_clip * vec4(v_world, 1.0);
}`

const FRAGMENT = `#version 300 es
precision highp float;
precision highp sampler2DArray;
uniform sampler2DArray u_textures;
uniform sampler2D u_ramp;
uniform sampler2D u_fog;
uniform vec4 u_tone; // gain, gamma, contrast, texture size
uniform vec3 u_rampRange; // lowest, 1 / span, whether there is one
uniform vec4 u_water; // level, 1 / deepest, 1 / clear, most (0: there's no water)
uniform vec2 u_snow; // from, 1 / fade (0: there's no snow)
uniform vec3 u_snowColor;
uniform vec3 u_shallow;
uniform vec3 u_deep;
uniform vec4 u_fogPlace; // west, south, 1 / width, 1 / height
uniform vec4 u_fogColor; // and how much of it
uniform vec2 u_fogUse; // whether there is any, whether it hides
uniform sampler2D u_tint;
uniform vec4 u_tintPlace; // west, north, 1 / width, 1 / height
uniform float u_tintShare; // 0: there is none
uniform vec2 u_cut; // things are whole from this far from the camera, and how fast they go before that
in vec3 v_world;
in vec3 v_normal;
in vec2 v_uv;
flat in vec4 v_tint;
flat in vec3 v_surface; // texture, clip, whether its back is left out
flat in float v_side;
in float v_open; // how much light gets between the leaves here: less further down
out vec4 color;
const vec3 SUN = vec3(-0.4494, 0.7989, 0.3995);
void main() {
  float clipped = v_surface.y;
  // A copy that's mirrored has its fronts the other way round.
  if (v_surface.z > 0.0 && gl_FrontFacing == (v_side > 0.0)) discard;
  float grain = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  if ((u_cut.x - 1.0 / gl_FragCoord.w) * u_cut.y > grain) discard;
  vec3 base = v_tint.rgb;
  vec2 texel = v_uv * u_tone.w;
  vec2 dx = dFdx(texel), dy = dFdy(texel);
  vec3 across = dFdx(v_world), up = dFdy(v_world);
  if (v_surface.x >= 0.0) {
    vec4 t = texture(u_textures, vec3(v_uv, v_surface.x));
    // A cut-out's smaller pictures are fainter: without this, far leaves would vanish.
    float level = max(0.0, 0.5 * log2(max(dot(dx, dx), dot(dy, dy))));
    if (clipped > 0.0 && t.a * (1.0 + level * 0.3) < clipped) discard;
    base *= t.rgb / max(t.a, 0.004);
  }
  vec2 fogAt = (v_world.xz - u_fogPlace.xy) * u_fogPlace.zw;
  float unexplored = u_fogUse.x * (1.0 - texture(u_fog, fogAt).r);
  if (u_fogUse.y > 0.0 && unexplored > 0.5) discard;
  // The face's own normal, on the side that's looked at (the axes are left-handed), and the
  // vertices' smooth one, which hides the facets. Where they differ a lot there's an edge.
  vec3 face = normalize(cross(up, across));
  vec3 n = normalize(v_normal);
  if (dot(n, face) < 0.0) n = -n;
  n = normalize(mix(face, n, smoothstep(0.82, 0.97, dot(n, face))));
  float sun = dot(n, SUN);
  // What faces away gets some light from all around, or the sides of things are black.
  float light = 0.62 + (sun > 0.0 ? 0.47 : 0.22) * sun;
  if (clipped > 0.0) light = mix(light, 0.95, 0.45) * v_open;
  vec3 c = u_tone.x * pow(base, vec3(u_tone.y));
  if (u_rampRange.z > 0.0) c = mix(texture(u_ramp, vec2((v_world.y - u_rampRange.x) * u_rampRange.y, 0.5)).rgb, c, v_tint.a);
  float snow = clamp((v_world.y - u_snow.x) * u_snow.y, 0.0, 1.0) * clamp(n.y * 1.6, 0.0, 1.0);
  c = mix(c, u_snowColor, snow * 0.85) * pow(light, u_tone.z);
  float depth = u_water.x - v_world.y;
  if (u_water.w > 0.0 && depth > 0.0) c = mix(mix(u_shallow, u_deep, min(depth * u_water.y, 1.0)), c, u_water.w * exp(-depth * u_water.z));
  vec4 tint = u_tintShare * texture(u_tint, vec2(v_world.x - u_tintPlace.x, u_tintPlace.y - v_world.z) * u_tintPlace.zw);
  c = c * (1.0 - tint.a) + tint.rgb;
  color = vec4(mix(c, u_fogColor.rgb, unexplored * u_fogColor.a), 1.0);
}`

/** What's nearer to the camera than these shares of the way to what it looks at fades out:
 * it would only be in the way. */
const CUT = [0.3, 0.38]

/** Copies smaller than this on screen (pixels) are left to the picture of the ground. */
export const SMALLEST = 9
/** From this size on they stand at their full height. */
export const FULL = 16

const NO_WATER: NonNullable<ObjectsLook['water']> = { level: 0, shallow: [0, 0, 0], deep: [0, 0, 0], deepest: 1, clear: 1, most: 0 }

type Uniforms = Record<string, WebGLUniformLocation | null>

interface Gpu {
  gl: WebGL2RenderingContext
  program: WebGLProgram
  uniforms: Uniforms
  vertices: WebGLBuffer
  indices: WebGLBuffer
  ids: WebGLBuffer
  arrays: Map<MeshPart, WebGLVertexArrayObject>
  textures: { copies: WebGLTexture; materials: WebGLTexture; pictures: WebGLTexture; ramp: WebGLTexture; fog: WebGLTexture; tint: WebGLTexture }
}

/** The models' textures, one after the other. */
interface Pictures {
  data: Uint8Array<ArrayBuffer> | null
  tile: number
  count: number
}

/** Draws a game's models, if its map has any, and knows where heights are on screen. It's put
 * on a map once: what it loads goes to the graphics card and isn't kept. */
export class ModelsLayer implements CustomLayerInterface {
  readonly id = MODELS_LAYER
  readonly type = 'custom' as const
  readonly renderingMode = '3d' as const
  readonly hasModels: boolean

  #projection: Projection
  #look: ObjectsLook
  #terrain: () => TerrainScale
  #worker: Worker | null = null
  /** The models, until they're sent to the graphics card. */
  #loaded: { objects: Unpacked; pictures: Pictures } | null = null
  /** What's left to send, some of it every frame (see `UPLOAD_MS`). */
  #uploads: Slices | null = null
  /** Says which of them to draw, once they're all there. */
  #chooser: CopyChooser | null = null
  /** Pixels a side of their textures. */
  #tile: number
  #map: MlMap | null = null
  #gpu: Gpu | null = null
  #fog: { fog: Fog; hide: boolean } | null = null
  /** The explored cells the graphics card has (null: none, all counts as explored), and
   * whether there may be new ones. */
  #fogDrawn: Uint8Array | null = null
  #fogStale = true
  /** Colours over the ground that are yet to be sent (null: none, undefined: they have been). */
  #tint: HTMLCanvasElement | null | undefined = null
  #tintShare = 0
  /** The map's size on the page, kept here as asking the page for it every frame is slow. */
  #size = { width: 1, height: 1 }
  /** From the game's world to clip space, as last drawn, and whether it has been. */
  #clip = new Float64Array(16)
  #drawn = false
  /** The same for the graphics card. */
  #clip32 = new Float32Array(16)
  /** What the copies were last chosen for. */
  #chosenFor = new Float64Array(16)

  /** `terrain`: how it's drawn right now. */
  constructor(gameId: string, info: ObjectsInfo | undefined, projection: Projection, terrain: () => TerrainScale) {
    this.#projection = projection
    this.#look = info?.look ?? { gain: 1, gamma: 1 }
    this.#terrain = terrain
    this.hasModels = info !== undefined
    this.#tile = info?.textures?.tile ?? 1
    if (!info) return
    const { textures } = info
    this.#worker = new Worker(new URL('../lib/objects3d.worker.ts', import.meta.url), { type: 'module' })
    this.#worker.onmessage = ({ data }: MessageEvent<ObjectsReply>) => {
      this.#worker?.terminate()
      this.#worker = null
      if ('error' in data) return logUiError(`3D models: ${data.error}`)
      this.#loaded = { objects: data.objects, pictures: { data: data.textures, tile: this.#tile, count: textures?.count ?? 1 } }
      this.#startUpload()
    }
    this.#worker.onerror = (e) => logUiError(`3D models: ${e.message}`)
    const url = (file: string) => new URL(gameAssetUrl(gameId, file), location.href).href
    const request: ObjectsRequest = { file: url(info.file), textures: textures && { url: url(textures.file), tile: textures.tile, columns: textures.columns, count: textures.count } }
    this.#worker.postMessage(request)
  }

  /** The fog of war over the models; call it again when more has been explored. `hide`:
   * what's unexplored is left out, rather than shaded. */
  setFog(fog: Fog | null, hide: boolean) {
    this.#fog = fog && { fog, hide }
    this.#fogStale = true
    this.#map?.triggerRepaint()
  }

  /** Colours that lie over the ground, for the models to take as well: a picture of the
   * map's square, north up, and how much of it shows. */
  setTint(picture: HTMLCanvasElement | null, share: number) {
    this.#tint = picture
    this.#tintShare = picture ? share : 0
    this.#map?.triggerRepaint()
  }

  /** Where a spot in the world is on screen (CSS pixels), or null behind the camera. */
  project(east: number, up: number, north: number): { x: number; y: number } | null {
    if (!this.#drawn) return null
    const m = this.#clip
    const { width, height } = this.#size
    const at = (row: number) => m[row] * east + m[4 + row] * up + m[8 + row] * north + m[12 + row]
    const w = at(3)
    return w > 0 ? { x: ((at(0) / w + 1) / 2) * width, y: ((1 - at(1) / w) / 2) * height } : null
  }

  /** Stops loading. The graphics card's part is let go in `onRemove`. */
  dispose() {
    this.#worker?.terminate()
    this.#worker = null
  }

  onAdd(map: MlMap, context: WebGLRenderingContext | WebGL2RenderingContext) {
    const gl = context as WebGL2RenderingContext
    this.#map = map
    const program = link(gl, VERTEX.replaceAll('SMALLEST', SMALLEST.toFixed(1)).replaceAll('FULL', FULL.toFixed(1)), FRAGMENT)
    const uniforms: Uniforms = {}
    for (let i = 0; i < gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS); i++) {
      const name = gl.getActiveUniform(program, i)!.name
      uniforms[name] = gl.getUniformLocation(program, name)
    }
    const gpu: Gpu = {
      gl,
      program,
      uniforms,
      vertices: gl.createBuffer(),
      indices: gl.createBuffer(),
      ids: gl.createBuffer(),
      arrays: new Map(),
      textures: {
        copies: gl.createTexture(),
        materials: gl.createTexture(),
        pictures: gl.createTexture(),
        ramp: gl.createTexture(),
        fog: gl.createTexture(),
        tint: gl.createTexture(),
      },
    }
    this.#gpu = gpu
    map.on('resize', this.#measure)
    this.#measure()
    this.#startUpload()
  }

  onRemove(map: MlMap) {
    const gpu = this.#gpu
    map.off('resize', this.#measure)
    this.#map = null
    this.#gpu = null
    this.#uploads?.return()
    this.#uploads = null
    this.#chooser = null
    if (!gpu) return
    const { gl } = gpu
    gl.deleteProgram(gpu.program)
    for (const buffer of [gpu.vertices, gpu.indices, gpu.ids]) gl.deleteBuffer(buffer)
    for (const texture of Object.values(gpu.textures)) gl.deleteTexture(texture)
    for (const array of gpu.arrays.values()) gl.deleteVertexArray(array)
  }

  #measure = () => {
    const { clientWidth, clientHeight } = this.#map!.getCanvas()
    this.#size = { width: clientWidth || 1, height: clientHeight || 1 }
  }

  /** Once there are models, and a map to show them on. */
  #startUpload() {
    if (!this.#gpu || !this.#loaded) return
    const { objects, pictures } = this.#loaded
    this.#loaded = null
    this.#chooser = new CopyChooser(objects)
    this.#uploads = upload(this.#gpu, objects, pictures, this.#look)
    this.#map?.triggerRepaint()
  }

  /** Whether the graphics card has everything, after sending it some more if not. */
  #uploaded({ gl }: Gpu): boolean {
    if (!this.#uploads) return true
    gl.bindVertexArray(null)
    const until = performance.now() + UPLOAD_MS
    let done = false
    while (!done && performance.now() < until) done = this.#uploads.next().done === true
    if (done) this.#uploads = null
    else this.#map?.triggerRepaint()
    return done
  }

  render(gl: WebGLRenderingContext | WebGL2RenderingContext, { defaultProjectionData, fov }: CustomRenderMethodInput) {
    const clip = worldToClip(defaultProjectionData.mainMatrix as Float64Array, this.#projection, this.#terrain(), this.#clip)
    this.#drawn = true
    const gpu = this.#gpu
    const chooser = this.#chooser
    if (!gpu || !chooser || !this.#uploaded(gpu)) return
    // MapLibre may have fewer pixels than the screen: it keeps very large maps in bounds.
    const ratio = gl.drawingBufferWidth / this.#size.width
    const chosenFor = this.#chosenFor
    if (clip.some((v, i) => v !== chosenFor[i])) {
      chosenFor.set(clip)
      const view: View = { clip, width: gl.drawingBufferWidth, smallest: SMALLEST * ratio, error: ERROR * ratio }
      const count = chooser.choose(view)
      gpu.gl.bindVertexArray(null)
      gpu.gl.bindBuffer(gl.ARRAY_BUFFER, gpu.ids)
      gpu.gl.bufferSubData(gl.ARRAY_BUFFER, 0, chooser.ids, 0, count)
    }
    if (chooser.drawCount) this.#draw(gpu, chooser, fov)
  }

  #draw(gpu: Gpu, { draws, drawCount }: CopyChooser, fov: number) {
    const { gl, uniforms: u, textures } = gpu
    const clip = this.#clip
    const { width, height } = this.#size
    /** How far away what the camera looks at is, as clip space has it. */
    const focus = height / 2 / Math.tan(fov / 2)
    const look = this.#look
    gl.useProgram(gpu.program)
    gl.disable(gl.BLEND)
    gl.disable(gl.CULL_FACE)
    this.#useFog(gpu)
    this.#useTint(gpu)
    const bind = (unit: number, target: number, texture: WebGLTexture, uniform: string) => {
      gl.activeTexture(gl.TEXTURE0 + unit)
      gl.bindTexture(target, texture)
      gl.uniform1i(u[uniform], unit)
    }
    bind(0, gl.TEXTURE_2D, textures.copies, 'u_copies')
    bind(1, gl.TEXTURE_2D, textures.materials, 'u_materials')
    bind(2, gl.TEXTURE_2D_ARRAY, textures.pictures, 'u_textures')
    bind(3, gl.TEXTURE_2D, textures.ramp, 'u_ramp')
    bind(4, gl.TEXTURE_2D, textures.fog, 'u_fog')
    bind(5, gl.TEXTURE_2D, textures.tint, 'u_tint')
    this.#clip32.set(clip)
    gl.uniformMatrix4fv(u.u_clip, false, this.#clip32)
    gl.uniform4f(u.u_tone, look.gain, look.gamma, look.contrast ?? look.gamma, this.#tile)
    const [low, high] = look.ramp ? [look.ramp[0][0], look.ramp[look.ramp.length - 1][0]] : [0, 1]
    gl.uniform3f(u.u_rampRange, low, 1 / (high - low), look.ramp ? 1 : 0)
    const { from, fade, color } = look.snow ?? { from: 0, fade: Infinity, color: [0, 0, 0] }
    gl.uniform2f(u.u_snow, from, 1 / fade)
    gl.uniform3f(u.u_snowColor, color[0] / 255, color[1] / 255, color[2] / 255)
    const { level, shallow, deep, deepest, clear, most } = look.water ?? NO_WATER
    gl.uniform4f(u.u_water, level, 1 / deepest, 1 / clear, most)
    gl.uniform3f(u.u_shallow, shallow[0] / 255, shallow[1] / 255, shallow[2] / 255)
    gl.uniform3f(u.u_deep, deep[0] / 255, deep[1] / 255, deep[2] / 255)
    gl.uniform2f(u.u_cut, CUT[1] * focus, 1 / ((CUT[1] - CUT[0]) * focus))
    const perMetre = (Math.hypot(clip[0], clip[4], clip[8]) * width) / 2
    for (let i = 0; i < drawCount; i++) {
      const { mesh, size, first, count } = draws[i]
      gl.bindVertexArray(this.#arrayOf(gpu, mesh))
      gl.bindBuffer(gl.ARRAY_BUFFER, gpu.ids)
      gl.vertexAttribIPointer(3, 1, gl.UNSIGNED_INT, 0, first * 4)
      gl.uniform3fv(u.u_min, mesh.min)
      gl.uniform3fv(u.u_span, mesh.span)
      gl.uniform2f(u.u_grow, perMetre, size)
      gl.drawElementsInstanced(gl.TRIANGLES, mesh.count, mesh.wide ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT, mesh.indices, count)
    }
    gl.bindVertexArray(null)
  }

  #arrayOf(gpu: Gpu, mesh: MeshPart): WebGLVertexArrayObject {
    const known = gpu.arrays.get(mesh)
    if (known) return known
    const { gl } = gpu
    const array = gl.createVertexArray()
    gl.bindVertexArray(array)
    gl.bindBuffer(gl.ARRAY_BUFFER, gpu.vertices)
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gpu.indices)
    for (let i = 0; i < 5; i++) gl.enableVertexAttribArray(i)
    gl.vertexAttribPointer(0, 3, gl.UNSIGNED_SHORT, true, VERTEX_BYTES, mesh.vertices)
    gl.vertexAttribIPointer(1, 1, gl.UNSIGNED_SHORT, VERTEX_BYTES, mesh.vertices + 6)
    gl.vertexAttribPointer(2, 2, gl.SHORT, false, VERTEX_BYTES, mesh.vertices + 8)
    gl.vertexAttribDivisor(3, 1)
    gl.vertexAttribPointer(4, 2, gl.BYTE, true, VERTEX_BYTES, mesh.vertices + NORMAL_OFFSET)
    gpu.arrays.set(mesh, array)
    return array
  }

  #useTint({ gl, uniforms: u, textures }: Gpu) {
    if (this.#tint !== undefined) {
      gl.activeTexture(gl.TEXTURE5)
      gl.bindTexture(gl.TEXTURE_2D, textures.tint)
      plainPixels(gl)
      if (this.#tint) {
        // See-through edges would otherwise have a dark rim.
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true)
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, this.#tint)
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false)
      } else {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4))
      }
      plain(gl, gl.TEXTURE_2D, gl.LINEAR)
      this.#tint = undefined
    }
    const { minEast, maxEast, minNorth, maxNorth } = this.#projection
    gl.uniform4f(u.u_tintPlace, minEast, maxNorth, 1 / (maxEast - minEast), 1 / (maxNorth - minNorth))
    gl.uniform1f(u.u_tintShare, this.#tintShare)
  }

  #useFog({ gl, uniforms: u, textures }: Gpu) {
    gl.uniform2f(u.u_fogUse, this.#fog ? 1 : 0, this.#fog?.hide ? 1 : 0)
    if (!this.#fog) {
      // One explored cell, which lets go of the ones there were.
      if (this.#fogStale) uploadCells(gl, textures.fog, new Uint8Array([255]), 1, 1)
      this.#fogStale = false
      this.#fogDrawn = null
      return
    }
    const { fog } = this.#fog
    const { width, height, cell } = fog
    if (this.#fogStale) {
      this.#fogStale = false
      if (this.#fogDrawn?.length !== fog.bits.length) {
        uploadCells(gl, textures.fog, cellBytes(fog, { left: 0, top: 0, right: width, bottom: height }), width, height)
        this.#fogDrawn = fog.bits.slice()
      } else {
        const changed = changedCells(this.#fogDrawn, fog.bits, width, height)
        if (changed) updateCells(gl, textures.fog, cellBytes(fog, changed), changed)
        this.#fogDrawn.set(fog.bits)
      }
    }
    gl.uniform4f(u.u_fogPlace, fog.minEast, fog.minNorth, 1 / (width * cell), 1 / (height * cell))
    gl.uniform4f(u.u_fogColor, CLOUD_COLOR[0] / 255, CLOUD_COLOR[1] / 255, CLOUD_COLOR[2] / 255, FOG_SHADE)
  }
}

function link(gl: WebGL2RenderingContext, vertex: string, fragment: string): WebGLProgram {
  const program = gl.createProgram()
  for (const [type, source] of [
    [gl.VERTEX_SHADER, vertex],
    [gl.FRAGMENT_SHADER, fragment],
  ] as const) {
    const shader = gl.createShader(type)!
    gl.shaderSource(shader, source)
    gl.compileShader(shader)
    gl.attachShader(program, shader)
    gl.deleteShader(shader)
  }
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const logs = (gl.getAttachedShaders(program) ?? []).map((s) => gl.getShaderInfoLog(s))
    logUiError(`3D models: ${[gl.getProgramInfoLog(program), ...logs].join(' ')}`)
  }
  return program
}

function plain(gl: WebGL2RenderingContext, target: number, filter: number) {
  gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, filter)
  gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, filter)
  gl.texParameteri(target, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
  gl.texParameteri(target, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
}

/** MapLibre leaves its own settings for unpacking pixels behind. */
function plainPixels(gl: WebGL2RenderingContext) {
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false)
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false)
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
}

/**
 * Sends the models to the graphics card, a slice at a time: MapLibre may draw between two of
 * them. Each array is let go of once it's there, rather than holding on to a second set.
 */
function* upload({ gl, vertices, indices, ids, textures }: Gpu, objects: Unpacked, pictures: Pictures, look: ObjectsLook): Slices {
  gl.bindBuffer(gl.ARRAY_BUFFER, ids)
  gl.bufferData(gl.ARRAY_BUFFER, (objects.scales.length + 1) * 4, gl.DYNAMIC_DRAW)
  uploadMaterials(gl, textures.materials, objects.materials)
  uploadRamp(gl, textures.ramp, look.ramp)
  yield* uploadBuffer(gl, gl.ARRAY_BUFFER, vertices, objects.vertices)
  objects.vertices = new Uint8Array(0)
  yield* uploadBuffer(gl, gl.ELEMENT_ARRAY_BUFFER, indices, objects.indices)
  objects.indices = new Uint8Array(0)
  yield* uploadCopies(gl, textures.copies, objects.copies)
  objects.copies = new Float32Array(0)
  yield* uploadPictures(gl, textures.pictures, pictures)
  pictures.data = null
}

type Slices = Generator<void, void, void>

function* uploadBuffer(gl: WebGL2RenderingContext, target: number, buffer: WebGLBuffer, data: Uint8Array): Slices {
  gl.bindBuffer(target, buffer)
  gl.bufferData(target, data.byteLength, gl.STATIC_DRAW)
  for (let at = 0; at < data.length; at += UPLOAD_SLICE) {
    gl.bindBuffer(target, buffer)
    gl.bufferSubData(target, at, data, at, Math.min(UPLOAD_SLICE, data.length - at))
    yield
  }
}

function* uploadCopies(gl: WebGL2RenderingContext, texture: WebGLTexture, copies: Float32Array): Slices {
  const row = COPIES_PER_ROW * 12
  const rows = copies.length / row
  const step = Math.floor(UPLOAD_SLICE / (row * 4))
  gl.bindTexture(gl.TEXTURE_2D, texture)
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32F, COPIES_PER_ROW * 3, rows)
  plain(gl, gl.TEXTURE_2D, gl.NEAREST)
  for (let y = 0; y < rows; y += step) {
    plainPixels(gl)
    gl.bindTexture(gl.TEXTURE_2D, texture)
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, y, COPIES_PER_ROW * 3, Math.min(step, rows - y), gl.RGBA, gl.FLOAT, copies, y * row)
    yield
  }
}

/**
 * By way of a buffer, as a texture that's filled a slice at a time is cleared first: each of
 * its hundreds of layers by itself, which takes longer than all the rest.
 */
function* uploadPictures(gl: WebGL2RenderingContext, texture: WebGLTexture, { data, tile, count }: Pictures): Slices {
  const target = gl.TEXTURE_2D_ARRAY
  const buffer = data && gl.createBuffer()
  try {
    if (buffer) yield* uploadBuffer(gl, gl.ARRAY_BUFFER, buffer, data)
    plainPixels(gl)
    gl.bindTexture(target, texture)
    gl.bindBuffer(gl.PIXEL_UNPACK_BUFFER, buffer)
    if (buffer) gl.texImage3D(target, 0, gl.RGBA8, tile, tile, count, 0, gl.RGBA, gl.UNSIGNED_BYTE, 0)
    else gl.texImage3D(target, 0, gl.RGBA8, tile, tile, count, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
    // MapLibre's own pictures come straight from memory.
    gl.bindBuffer(gl.PIXEL_UNPACK_BUFFER, null)
  } finally {
    // Also when the map goes away halfway (see `onRemove`).
    gl.deleteBuffer(buffer)
  }
  gl.generateMipmap(target)
  gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR)
  gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
  const sharper = gl.getExtension('EXT_texture_filter_anisotropic')
  if (sharper) gl.texParameteri(target, sharper.TEXTURE_MAX_ANISOTROPY_EXT, 4)
}

/** Two texels a material: colour and share, then texture and the alpha of its gaps. */
function uploadMaterials(gl: WebGL2RenderingContext, texture: WebGLTexture, materials: number[][]) {
  const rows = Math.max(1, Math.ceil((materials.length * 2) / 1024))
  const data = new Float32Array(rows * 1024 * 4)
  materials.forEach(([layer, r, g, b, clip, share, solid], i) => data.set([r, g, b, share, layer, clip, solid], i * 8))
  plainPixels(gl)
  gl.bindTexture(gl.TEXTURE_2D, texture)
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, 1024, rows, 0, gl.RGBA, gl.FLOAT, data)
  plain(gl, gl.TEXTURE_2D, gl.NEAREST)
}

function uploadRamp(gl: WebGL2RenderingContext, texture: WebGLTexture, ramp: ObjectsLook['ramp']) {
  const data = new Uint8Array(RAMP_STEPS * 4).fill(255)
  if (ramp) {
    const [low, high] = [ramp[0][0], ramp[ramp.length - 1][0]]
    for (let i = 0, at = 0; i < RAMP_STEPS; i++) {
      const height = low + ((high - low) * (i + 0.5)) / RAMP_STEPS
      while (at < ramp.length - 2 && ramp[at + 1][0] < height) at++
      const [from, to] = [ramp[at], ramp[at + 1]]
      const t = Math.min(1, Math.max(0, (height - from[0]) / (to[0] - from[0])))
      for (let k = 0; k < 3; k++) data[i * 4 + k] = Math.round(from[k + 1] + (to[k + 1] - from[k + 1]) * t)
    }
  }
  plainPixels(gl)
  gl.bindTexture(gl.TEXTURE_2D, texture)
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, RAMP_STEPS, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, data)
  plain(gl, gl.TEXTURE_2D, gl.LINEAR)
}

/** A block of the fog's cells, a byte each: 255 where it's been explored. */
function cellBytes(fog: Fog, { left, top, right, bottom }: CellRect): Uint8Array {
  const out = new Uint8Array((right - left) * (bottom - top))
  let at = 0
  for (let row = top; row < bottom; row++) for (let col = left; col < right; col++) out[at++] = isExplored(fog, col, row) ? 255 : 0
  return out
}

function updateCells(gl: WebGL2RenderingContext, texture: WebGLTexture, cells: Uint8Array, { left, top, right, bottom }: CellRect) {
  plainPixels(gl)
  gl.activeTexture(gl.TEXTURE4)
  gl.bindTexture(gl.TEXTURE_2D, texture)
  gl.texSubImage2D(gl.TEXTURE_2D, 0, left, top, right - left, bottom - top, gl.RED, gl.UNSIGNED_BYTE, cells)
}

function uploadCells(gl: WebGL2RenderingContext, texture: WebGLTexture, cells: Uint8Array, width: number, height: number) {
  plainPixels(gl)
  gl.activeTexture(gl.TEXTURE4)
  gl.bindTexture(gl.TEXTURE_2D, texture)
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, width, height, 0, gl.RED, gl.UNSIGNED_BYTE, cells)
  plain(gl, gl.TEXTURE_2D, gl.LINEAR)
}
