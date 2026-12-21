// The game's own models in the 3D views, and the water around them: on the ground of the
// surface (`modelsLayer.ts`), or in the rooms under it (`cave3d.ts`). The data is packed by
// `scripts/pack-models.ts` (see `lib/objects3d.ts`).
//
// A model is drawn in one go for all its copies in view. Which those are, and at which level
// of detail, is worked out here, and only when the camera has moved.

import { CLOUD_COLOR } from '../lib/clouds'
import { logUiError } from '../lib/errors'
import { changedCells, isExplored, type CellRect, type Fog } from '../lib/fog'
import { gameAssetUrl, type Floors } from '../lib/map3d'
import type { ObjectsInfo, ObjectsLook, TextureSheet } from '../lib/objects3d'
import type { ObjectsReply, ObjectsRequest, Pictures } from '../lib/objects3d.worker'
import { COPIES_PER_ROW, NORMAL_OFFSET, UV_STEPS, VERTEX_BYTES } from '../lib/objects3d'
import { Pace } from '../lib/pace3d'
import type { Projection } from '../lib/projection'
import { CopyChooser, eyeOf, GROWN, type Draw, type View } from '../lib/cull3d'
import { link, type Program as Linked } from './program'
import { FOG_SHADE } from './style'
import { WaterSurfaces, type Water } from './water3d'

/** How long a frame may take over sending the models to the graphics card (milliseconds). */
const UPLOAD_MS = 4
/** Most bytes sent in one go: the clock is looked at in between. */
const UPLOAD_SLICE = 1024 * 1024
/** Frames drawn after the models were let go of: the browser holds on to some of their memory
 * until there have been a few (Chromium on Windows: ten or so). */
const EMPTYING_FRAMES = 20
/** Steps of height colours in the texture `look.ramp` is turned into. */
const RAMP_STEPS = 512

/** In a row of the texture that says which copies are drawn. */
const IDS_PER_ROW = 1024

/** How far a surface may be off on screen (pixels) for a level of detail to do. */
const ERROR = 1.2

const VERTEX = `#version 300 es
precision highp float;
precision highp int;
uniform mat4 u_clip;
uniform highp sampler2D u_copies;
uniform highp sampler2D u_materials;
uniform highp usampler2D u_ids;
// The model's lowest corner and its first place in u_ids, then its sides and how many times
// the size it shows from it is at a distance of 1 (0: it's there at once).
uniform vec4 u_draw[2];
layout(location = 0) in uvec4 a_vertex; // position and material
layout(location = 1) in ivec2 a_uv;
layout(location = 2) in vec2 a_normal;
out vec3 v_world;
out vec3 v_normal;
out vec2 v_uv;
flat out vec4 v_tint;
flat out vec4 v_surface;
out float v_open;
void main() {
  int place = int(u_draw[0].w) + gl_InstanceID;
  int copy = int(texelFetch(u_ids, ivec2(place % ${IDS_PER_ROW}, place / ${IDS_PER_ROW}), 0).r);
  ivec2 at = ivec2(copy % ${COPIES_PER_ROW} * 3, copy / ${COPIES_PER_ROW});
  vec4 row0 = texelFetch(u_copies, at, 0);
  vec4 row1 = texelFetch(u_copies, at + ivec2(1, 0), 0);
  vec4 row2 = texelFetch(u_copies, at + ivec2(2, 0), 0);
  vec3 share = vec3(a_vertex.xyz) / 65535.0;
  vec4 p = vec4(u_draw[0].xyz + share * u_draw[1].xyz, 1.0);
  vec3 stretch = row0.xyz * row0.xyz + row1.xyz * row1.xyz + row2.xyz * row2.xyz;
  vec3 n = vec3(a_normal, 1.0 - abs(a_normal.x) - abs(a_normal.y));
  n.xy += mix(vec2(1.0), vec2(-1.0), greaterThanEqual(n.xy, vec2(0.0))) * max(-n.z, 0.0);
  // Normals lean the other way where a copy is stretched.
  n /= max(stretch, vec3(1e-12));
  v_normal = normalize(vec3(dot(row0.xyz, n), dot(row1.xyz, n), dot(row2.xyz, n)));
  v_open = 1.0;
  if (u_draw[1].w > 0.0) {
    // How far up the copy it is, whichever way its model was made and it has been turned.
    vec3 rise = row1.xyz * u_draw[1].xyz;
    float up = dot(abs(rise), mix(1.0 - share, share, greaterThan(rise, vec3(0.0))));
    v_open = mix(0.5, 1.15, up / max(dot(abs(rise), vec3(1.0)), 1e-9));
    // Copies rise out of the ground picture as they come near, rather than appear at once.
    float size = u_draw[1].w * sqrt(max(stretch.x, max(stretch.y, stretch.z)));
    float w = (u_clip * vec4(row0.w, row1.w, row2.w, 1.0)).w;
    p.xyz *= clamp((size / max(w, 1e-9) - 1.0) / ${GROWN - 1}, 0.05, 1.0);
  }
  v_world = vec3(dot(row0, p), dot(row1, p), dot(row2, p));
  v_uv = vec2(a_uv) * (1.0 / ${UV_STEPS}.0);
  int m = int(a_vertex.w) * 2;
  v_tint = texelFetch(u_materials, ivec2(m % 1024, m / 1024), 0);
  v_surface = texelFetch(u_materials, ivec2(m % 1024 + 1, m / 1024), 0);
  gl_Position = u_clip * vec4(v_world, 1.0);
}`

/** With `GAPS` it leaves out pixels: the gaps in a leaf, what's unexplored, what's too close to
 * the camera, what's cut away. A graphics card that has to work out a pixel to know whether
 * it's there can't skip those behind it early on, so most things are drawn without. With
 * `PLACE` as well it says where in the world things are, rather than what they look like. */
const FRAGMENT = `precision highp float;
precision highp sampler2DArray;
uniform sampler2DArray u_textures;
uniform sampler2DArray u_sharp; // larger pictures of the first textures, which u_textures is without
uniform float u_sharpCount;
uniform sampler2D u_ramp;
uniform sampler2D u_fog;
uniform vec3 u_tone; // gain, gamma, contrast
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
in vec3 v_world;
in vec3 v_normal;
in vec2 v_uv;
flat in vec4 v_tint;
flat in vec4 v_surface; // texture, clip, whether its back is left out, how much it glows
#ifdef GAPS
uniform vec2 u_cut; // things are whole from this far from the camera, and how fast they go before that
uniform float u_shown; // how much of things shows
uniform vec2 u_steps; // how many times the textures of either can be halved
uniform float u_ceiling; // what's above this height is cut away
uniform highp sampler2D u_floors; // and what's more than u_floorsAbove over the floor here
uniform vec4 u_floorsPlace; // west, south, 1 / width, 1 / height
uniform float u_floorsAbove; // 0: no floors
#endif
in float v_open; // how much light gets between the leaves here: less further down
out vec4 color;
const vec3 SUN = vec3(-0.4494, 0.7989, 0.3995);
void main() {
  float clipped = v_surface.y;
#ifdef GAPS
  // The axes are left-handed, so what's called the front here is the back.
  if (v_surface.z > 0.0 && gl_FrontFacing || v_world.y > u_ceiling) discard;
  if (u_floorsAbove > 0.0) {
    vec2 at = (v_world.xz - u_floorsPlace.xy) * u_floorsPlace.zw;
    if (at == clamp(at, 0.0, 1.0) && v_world.y > texture(u_floors, at).r + u_floorsAbove) discard;
  }
  float grain = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  if (max((u_cut.x - 1.0 / gl_FragCoord.w) * u_cut.y, 1.0 - u_shown) > grain) discard;
#endif
  vec3 base = v_tint.rgb;
  vec2 dx = dFdx(v_uv), dy = dFdy(v_uv);
  vec3 across = dFdx(v_world), up = dFdy(v_world);
  if (v_surface.x >= 0.0) {
    bool sharp = v_surface.x < u_sharpCount;
    vec4 t = sharp ? textureGrad(u_sharp, vec3(v_uv, v_surface.x), dx, dy) : textureGrad(u_textures, vec3(v_uv, v_surface.x - u_sharpCount), dx, dy);
#ifdef GAPS
    if (clipped > 0.0) {
      // A cut-out's smaller pictures are fainter: without this, far leaves would vanish.
      float level = max(0.0, 0.5 * log2(max(dot(dx, dx), dot(dy, dy))) + (sharp ? u_steps.y : u_steps.x));
      if (t.a * (1.0 + level * 0.3) < clipped) discard;
    }
#endif
    base *= t.rgb / max(t.a, 0.004);
  }
  float unexplored = 0.0;
  if (u_fogUse.x > 0.0) unexplored = 1.0 - texture(u_fog, (v_world.xz - u_fogPlace.xy) * u_fogPlace.zw).r;
#ifdef GAPS
  if (u_fogUse.y > 0.0 && unexplored > 0.5) discard;
#endif
#ifdef PLACE
  color = vec4(v_world, 1.0);
  return;
#endif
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
  vec3 c = u_tone.x * (u_tone.y == 1.0 ? base : pow(base, vec3(u_tone.y)));
  if (u_rampRange.z > 0.0) c = mix(texture(u_ramp, vec2((v_world.y - u_rampRange.x) * u_rampRange.y, 0.5)).rgb, c, v_tint.a);
  float snow = clamp((v_world.y - u_snow.x) * u_snow.y, 0.0, 1.0) * clamp(n.y * 1.6, 0.0, 1.0);
  c = mix(mix(c, u_snowColor, snow * 0.85) * pow(light, u_tone.z), c, v_surface.w);
  float depth = u_water.x - v_world.y;
  if (u_water.w > 0.0 && depth > 0.0) c = mix(mix(u_shallow, u_deep, min(depth * u_water.y, 1.0)), c, u_water.w * exp(-depth * u_water.z));
  if (u_tintShare > 0.0) {
    vec4 tint = u_tintShare * texture(u_tint, vec2(v_world.x - u_tintPlace.x, u_tintPlace.y - v_world.z) * u_tintPlace.zw);
    c = c * (1.0 - tint.a) + tint.rgb;
  }
  color = vec4(mix(c, u_fogColor.rgb, unexplored * u_fogColor.a), 1.0);
}`

/** What's nearer to the camera than these shares of the way to what it looks at fades out:
 * it would only be in the way. */
const CUT = [0.3, 0.38]

/** Copies smaller than this on screen (pixels) are left to the picture of the ground, and the
 * same for the models that are only drawn close to the camera. Where there's no ground under
 * them, the smallest may be set lower (see `ModelsRenderer`). */
const SMALLEST = 9
const SMALLEST_NEAR = 24

/** A height above everything, for shaders, which needn't know infinity. */
const HIGHEST = 1e9

/** How long the camera is still before the models get all their detail (milliseconds). */
const STILL_AFTER = 150

const NO_WATER: NonNullable<ObjectsLook['water']> = { level: 0, shallow: [0, 0, 0], deep: [0, 0, 0], deepest: 1, clear: 1, most: 0 }

type Loaded = Exclude<ObjectsReply, { error: string }>

/** What the models are drawn on. */
export interface Host {
  canvas: HTMLCanvasElement
  /** Has another frame drawn. */
  requestRender: () => void
}

interface Program extends Linked {
  /** The frame its uniforms are of (0: it has none yet). */
  frame: number
  /** The `u_shown` it has. */
  shown: number
}

interface Gpu {
  gl: WebGL2RenderingContext
  /** What's drawn whole, and what has parts left out. */
  whole: Program
  gaps: Program
  /** The one that says where things are, and the single pixel it draws that in, once it's been asked. */
  place: { program: Program; target: WebGLFramebuffer; buffers: WebGLRenderbuffer[] } | null
  fog: WebGLTexture
  tint: WebGLTexture
  floors: WebGLTexture
}

/** What's cut away over a floor that rises and falls: more than `above` over it. */
export interface FloorCut {
  floors: Floors
  above: number
}

/** What the graphics card has of the models. */
interface Models {
  vertices: WebGLBuffer
  indices: WebGLBuffer
  /** By where the vertices start that indices count from. */
  arrays: Map<number, WebGLVertexArrayObject>
  textures: Record<'copies' | 'ids' | 'materials' | 'plain' | 'sharp' | 'ramp', WebGLTexture>
}

/** Which of a mesh's triangles: those without a back, those that show from both sides, and
 * those with gaps. */
type Kind = 'solid' | 'open' | 'gaps'

/** Draws a game's models and water, if its map has any, and knows where heights are on screen.
 * It's put on a host once. What it loads goes to the graphics card and isn't kept: after a
 * `release` it's loaded again. */
export class ModelsRenderer {
  readonly hasModels: boolean

  #projection: Projection
  #look: ObjectsLook
  #water: WaterSurfaces
  /** Nothing above this height is drawn. */
  #ceiling = HIGHEST
  #floorCut: FloorCut | null = null
  /** Whether the graphics card's copy of the floors is out of date. */
  #floorsStale = true
  /** What to load (null: there are no models). */
  #request: ObjectsRequest | null
  #worker: Worker | null = null
  /** The models, until they're sent to the graphics card. */
  #loaded: Loaded | null = null
  #models: Models | null = null
  /** Frames left to draw since they were let go of (see `EMPTYING_FRAMES`). */
  #emptying = 0
  /** What's left to send, some of it every frame (see `UPLOAD_MS`). */
  #uploads: Slices | null = null
  /** Says which of them to draw, once they're all there. */
  #chooser: CopyChooser | null = null
  /** How finely, and the timer that says the camera is still. */
  #pace = new Pace()
  #still: ReturnType<typeof setTimeout> | undefined
  #resting = false
  #textures: ObjectsInfo['textures']
  #host: Host | null = null
  #gpu: Gpu | null = null
  #fog: { fog: Fog; hide: boolean } | null = null
  /** The explored cells the graphics card has (null: none, all counts as explored), and
   * whether there may be new ones. */
  #fogDrawn: Uint8Array | null = null
  #fogStale = true
  /** Colours over the ground that are yet to be sent (null: none, undefined: they have been). */
  #tint: HTMLCanvasElement | null | undefined = null
  #tintShare = 0
  /** The host's size on the page, kept here as asking the page for it every frame is slow. */
  #size = { width: 1, height: 1 }
  /** From the game's world to clip space, as last drawn, and whether it has been. */
  #clip = new Float64Array(16)
  #drawn = false
  /** The same for the graphics card. */
  #clip32 = new Float32Array(16)
  /** How far away what the camera looks at is, as clip space has it. */
  #focus = 1
  #frame = 0
  /** What each draw has of its own (`u_draw`). */
  #own = new Float32Array(8)
  #smallest: number
  /** What the copies were last chosen for. */
  #chosenFor = new Float64Array(16)
  #chosenUnder = HIGHEST

  /** `smallest`: copies smaller than this on screen (pixels) are left out. */
  constructor(gameId: string, info: ObjectsInfo | undefined, water: Water[], projection: Projection, smallest = SMALLEST) {
    this.#projection = projection
    this.#smallest = smallest
    this.#look = info?.look ?? { gain: 1, gamma: 1 }
    this.#water = new WaterSurfaces(water)
    this.hasModels = info !== undefined
    this.#textures = info?.textures
    const url = (file: string) => new URL(gameAssetUrl(gameId, file), location.href).href
    const sheet = <T extends TextureSheet>(s: T) => ({ ...s, file: url(s.file) })
    this.#request = info
      ? {
          files: [info.file, ...(info.near ? [info.near] : [])].map(url),
          textures: info.textures && { ...sheet(info.textures), sharp: info.textures.sharp && sheet(info.textures.sharp) },
        }
      : null
    this.load()
  }

  /** Loads the models, unless they're here or on their way. */
  load() {
    if (!this.#request || this.#worker || this.#loaded || this.#models) return
    const worker = new Worker(new URL('../lib/objects3d.worker.ts', import.meta.url), { type: 'module' })
    this.#worker = worker
    worker.onmessage = ({ data }: MessageEvent<ObjectsReply>) => {
      if (this.#worker !== worker) return
      this.dispose()
      if ('error' in data) return logUiError(`3D models: ${data.error}`)
      this.#loaded = data
      this.#startUpload()
    }
    worker.onerror = (e) => logUiError(`3D models: ${e.message}`)
    worker.postMessage(this.#request)
  }

  /** Lets go of the models, and of the memory they take. */
  release() {
    this.dispose()
    this.#loaded = null
    this.#uploads?.return()
    this.#uploads = null
    this.#chooser = null
    this.#chosenFor.fill(0)
    clearTimeout(this.#still)
    const models = this.#models
    this.#models = null
    if (!models || !this.#gpu) return
    const { gl } = this.#gpu
    for (const buffer of [models.vertices, models.indices]) gl.deleteBuffer(buffer)
    for (const texture of Object.values(models.textures)) gl.deleteTexture(texture)
    for (const array of models.arrays.values()) gl.deleteVertexArray(array)
    // Most of it goes now, also if the window is hidden and nothing is drawn for a while.
    gl.flush()
    this.#emptying = EMPTYING_FRAMES
    this.#host?.requestRender()
  }

  /** Cuts away everything above this height (Infinity: nothing), from the next frame drawn on. */
  setCeiling(height: number) {
    this.#ceiling = Math.min(height, HIGHEST)
  }

  /** Cuts away what's more than `above` over the floor below it, as well as what's above the
   * ceiling (null: only that). */
  setFloorCut(cut: FloorCut | null) {
    if (cut?.floors === this.#floorCut?.floors && cut?.above === this.#floorCut?.above) return
    if (cut?.floors !== this.#floorCut?.floors) this.#floorsStale = true
    this.#floorCut = cut
    this.#host?.requestRender()
  }

  /** The fog of war over the models; call it again when more has been explored. `hide`:
   * what's unexplored is left out, rather than shaded. */
  setFog(fog: Fog | null, hide: boolean) {
    this.#fog = fog && { fog, hide }
    this.#fogStale = true
    this.#host?.requestRender()
  }

  /** Colours that lie over the ground, for the models to take as well: a picture of the
   * map's square, north up, and how much of it shows. */
  setTint(picture: HTMLCanvasElement | null, share: number) {
    this.#tint = picture
    this.#tintShare = picture ? share : 0
    this.#host?.requestRender()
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

  /** Stops loading. The graphics card's part is let go in `detach`. */
  dispose() {
    this.#worker?.terminate()
    this.#worker = null
  }

  attach(gl: WebGL2RenderingContext, host: Host) {
    this.#host = host
    this.#gpu = {
      gl,
      whole: program(gl, ''),
      gaps: program(gl, '#define GAPS\n'),
      place: null,
      fog: gl.createTexture(),
      tint: gl.createTexture(),
      floors: gl.createTexture(),
    }
    this.#floorsStale = true
    this.measure()
    this.#startUpload()
    this.#water.attach(gl, host.requestRender)
  }

  detach() {
    // Before letting go: a map that's being removed can't draw once more.
    this.#host = null
    this.release()
    this.#water.detach()
    const gpu = this.#gpu
    this.#gpu = null
    if (!gpu) return
    const { gl, place } = gpu
    for (const used of [gpu.whole, gpu.gaps, place?.program]) gl.deleteProgram(used?.program ?? null)
    gl.deleteFramebuffer(place?.target ?? null)
    for (const buffer of place?.buffers ?? []) gl.deleteRenderbuffer(buffer)
    for (const texture of [gpu.fog, gpu.tint, gpu.floors]) gl.deleteTexture(texture)
  }

  /** Of the host (CSS pixels). */
  get height(): number {
    return this.#size.height
  }

  /** Call it when the host has another size. */
  measure = () => {
    const { clientWidth, clientHeight } = this.#host!.canvas
    this.#size = { width: clientWidth || 1, height: clientHeight || 1 }
  }

  /** Once there are models, and a map to show them on. */
  #startUpload() {
    if (!this.#gpu || !this.#loaded) return
    const loaded = this.#loaded
    this.#loaded = null
    this.#chooser = new CopyChooser(loaded.objects, IDS_PER_ROW)
    const { gl } = this.#gpu
    this.#models = {
      vertices: gl.createBuffer(),
      indices: gl.createBuffer(),
      arrays: new Map(),
      textures: {
        copies: gl.createTexture(),
        ids: gl.createTexture(),
        materials: gl.createTexture(),
        plain: gl.createTexture(),
        sharp: gl.createTexture(),
        ramp: gl.createTexture(),
      },
    }
    this.#uploads = upload(gl, this.#models, loaded, this.#chooser.ids.length / IDS_PER_ROW, this.#look)
    this.#host?.requestRender()
  }

  /** Whether the graphics card has everything, after sending it some more if not. */
  #uploaded({ gl }: Gpu): boolean {
    if (!this.#uploads) return true
    gl.bindVertexArray(null)
    const until = performance.now() + UPLOAD_MS
    let done = false
    while (!done && performance.now() < until) done = this.#uploads.next().done === true
    if (done) this.#uploads = null
    else this.#host?.requestRender()
    return done
  }

  /** Draws the models and the water, with the depth of what's there already. `clip`: from the
   * game's world (east, up, north) to clip space. `focus`: how far away what the camera looks
   * at is, as that has it. */
  draw(clip: Float64Array, focus: number) {
    this.#clip.set(clip)
    this.#clip32.set(clip)
    this.#focus = focus
    this.#drawn = true
    if (this.#emptying && --this.#emptying) this.#host?.requestRender()
    const gpu = this.#gpu
    if (!gpu) return
    this.#frame++
    this.#updateFog(gpu)
    this.#updateTint(gpu)
    this.#updateFloors(gpu)
    this.#drawModels(gpu)
    this.#drawWater(gpu)
  }

  #drawModels(gpu: Gpu) {
    const { gl } = gpu
    const models = this.#models
    const chooser = this.#chooser
    if (!models || !chooser || !this.#uploaded(gpu)) return
    const clip = this.#clip
    // MapLibre may have fewer pixels than the screen: it keeps very large maps in bounds.
    const ratio = gl.drawingBufferWidth / this.#size.width
    const chosenFor = this.#chosenFor
    const moved = clip.some((v, i) => v !== chosenFor[i]) || this.#ceiling !== this.#chosenUnder
    if (moved || this.#resting) {
      chosenFor.set(clip)
      this.#chosenUnder = this.#ceiling
      if (moved) this.#resting = false
      else if ((this.#resting = this.#pace.rest())) this.#host?.requestRender()
      const { coarseness } = this.#pace
      const view: View = {
        clip,
        width: gl.drawingBufferWidth,
        smallest: this.#smallest * ratio * Math.sqrt(coarseness),
        near: SMALLEST_NEAR * ratio * coarseness,
        error: ERROR * ratio * coarseness,
        ceiling: this.#ceiling,
      }
      const count = chooser.choose(view)
      if (moved) this.#keepPace(chooser.triangles)
      plainPixels(gl)
      gl.activeTexture(gl.TEXTURE7)
      gl.bindTexture(gl.TEXTURE_2D, models.textures.ids)
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, IDS_PER_ROW, Math.ceil(count / IDS_PER_ROW), gl.RED_INTEGER, gl.UNSIGNED_INT, chooser.ids)
    }
    if (chooser.draws.length) this.#paint(gpu, models, chooser.draws)
  }

  #drawWater({ gl, fog }: Gpu) {
    this.#water.draw({
      clip: this.#clip32,
      eye: eyeOf(this.#clip),
      ceiling: this.#ceiling,
      setFog: (u) => {
        gl.activeTexture(gl.TEXTURE4)
        gl.bindTexture(gl.TEXTURE_2D, fog)
        gl.uniform1i(u.u_fog, 4)
        this.#setFogUniforms(gl, u)
      },
    })
  }

  /** The spot in the world (east, up, north) that's drawn at a point of the host (CSS pixels):
   * the nearest model's there, or null. */
  placeAt(x: number, y: number): [number, number, number] | null {
    const gpu = this.#gpu
    const models = this.#models
    const draws = this.#chooser?.draws
    if (!gpu || !models || this.#uploads || !draws?.length || !gpu.gl.getExtension('EXT_color_buffer_float')) return null
    const { gl } = gpu
    gpu.place ??= { program: program(gl, '#define GAPS\n#define PLACE\n'), ...onePixel(gl) }
    gl.bindFramebuffer(gl.FRAMEBUFFER, gpu.place.target)
    // The whole picture, of which only that one pixel is kept.
    const { width, height } = this.#size
    const ratio = gl.drawingBufferWidth / width
    gl.viewport(-Math.floor(x * ratio), -Math.floor((height - y) * ratio), gl.drawingBufferWidth, gl.drawingBufferHeight)
    gl.enable(gl.DEPTH_TEST)
    gl.depthFunc(gl.LEQUAL)
    gl.clearBufferfv(gl.COLOR, 0, [0, 0, 0, 0])
    gl.clearBufferfv(gl.DEPTH, 0, [1])
    this.#frame++
    this.#paint(gpu, models, draws, gpu.place.program)
    const out = new Float32Array(4)
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.FLOAT, out)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight)
    return out[3] ? [out[0], out[1], out[2]] : null
  }

  /** After a frame with the camera moving: how long it takes until there can be another, and
   * whether the camera moves on, if there's detail to come back once it doesn't. */
  #keepPace(triangles: number) {
    const coarser = this.#pace.coarseness > 1
    this.#pace.drew(triangles)
    const start = document.timeline.currentTime as number
    requestAnimationFrame((now) => this.#pace.took(now - start))
    clearTimeout(this.#still)
    if (!coarser) return
    this.#still = setTimeout(() => {
      this.#resting = true
      this.#host?.requestRender()
    }, STILL_AFTER)
  }

  /** `only`: the program to draw all of it with. */
  #paint(gpu: Gpu, models: Models, draws: Draw[], only?: Program) {
    const { gl } = gpu
    const clip = this.#clip
    const perMetre = (Math.hypot(clip[0], clip[4], clip[8]) * this.#size.width) / 2
    /** Pixels of the picture to one of the page's. */
    const ratio = gl.drawingBufferWidth / this.#size.width
    gl.disable(gl.BLEND)
    gl.cullFace(gl.FRONT)
    const { textures } = models
    const bind = (unit: number, target: number, texture: WebGLTexture) => {
      gl.activeTexture(gl.TEXTURE0 + unit)
      gl.bindTexture(target, texture)
    }
    bind(0, gl.TEXTURE_2D, textures.copies)
    bind(1, gl.TEXTURE_2D, textures.materials)
    bind(2, gl.TEXTURE_2D_ARRAY, textures.plain)
    bind(3, gl.TEXTURE_2D, textures.ramp)
    bind(4, gl.TEXTURE_2D, gpu.fog)
    bind(5, gl.TEXTURE_2D, gpu.tint)
    bind(6, gl.TEXTURE_2D_ARRAY, textures.sharp)
    bind(7, gl.TEXTURE_2D, textures.ids)
    bind(8, gl.TEXTURE_2D, gpu.floors)

    // There are hundreds of these, and what's changed between two of them costs more than the
    // draw itself: hence so little of it.
    let used: Program | null = null
    let vertices = -1
    let mirrored = false
    const own = this.#own
    const hides = this.#fog?.hide === true || this.#ceiling < HIGHEST || this.#floorCut !== null
    const pass = (kind: Kind) => {
      for (const { mesh, size, smallest, shown, mirrored: turned, distance, first, count } of draws) {
        const from = kind === 'solid' ? 0 : kind === 'open' ? mesh.solid : mesh.solid + mesh.open
        const indices = kind === 'solid' ? mesh.solid : kind === 'open' ? mesh.open : mesh.count - from
        if (!indices) continue
        const program = only ?? (kind === 'gaps' || shown < 1 || hides || distance < CUT[1] * this.#focus ? gpu.gaps : gpu.whole)
        if (program !== used) {
          gl.useProgram(program.program)
          if (!program.frame) this.#setLook(gl, program)
          if (program.frame !== this.#frame) this.#setView(gl, program)
          program.frame = this.#frame
          used = program
        }
        if (shown !== program.shown) gl.uniform1f(program.uniforms.u_shown, shown)
        program.shown = shown
        if (turned !== mirrored) gl.frontFace(turned ? gl.CW : gl.CCW)
        mirrored = turned
        if (mesh.vertices !== vertices) gl.bindVertexArray(arrayOf(gl, models, mesh.vertices))
        vertices = mesh.vertices
        own.set(mesh.min)
        own[3] = first
        own.set(mesh.span, 4)
        own[7] = (size * perMetre * ratio) / smallest
        gl.uniform4fv(program.uniforms['u_draw[0]'], own)
        gl.drawElementsInstanced(gl.TRIANGLES, indices, mesh.wide ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT, mesh.indices + from * (mesh.wide ? 4 : 2), count)
      }
    }
    gl.frontFace(gl.CCW)
    gl.enable(gl.CULL_FACE)
    pass('solid')
    gl.disable(gl.CULL_FACE)
    pass('open')
    pass('gaps')
    gl.frontFace(gl.CCW)
    gl.bindVertexArray(null)
  }

  /** The uniforms that never change. */
  #setLook(gl: WebGL2RenderingContext, { uniforms: u }: Program) {
    const look = this.#look
    for (const [unit, sampler] of ['u_copies', 'u_materials', 'u_textures', 'u_ramp', 'u_fog', 'u_tint', 'u_sharp', 'u_ids', 'u_floors'].entries()) gl.uniform1i(u[sampler], unit)
    gl.uniform3f(u.u_tone, look.gain, look.gamma, look.contrast ?? look.gamma)
    gl.uniform1f(u.u_sharpCount, this.#textures?.sharp?.count ?? 0)
    if (u.u_steps) gl.uniform2f(u.u_steps, Math.log2(this.#textures?.tile ?? 1), Math.log2(this.#textures?.sharp?.tile ?? 1))
    const [low, high] = look.ramp ? [look.ramp[0][0], look.ramp[look.ramp.length - 1][0]] : [0, 1]
    gl.uniform3f(u.u_rampRange, low, 1 / (high - low), look.ramp ? 1 : 0)
    const { from, fade, color } = look.snow ?? { from: 0, fade: Infinity, color: [0, 0, 0] }
    gl.uniform2f(u.u_snow, from, 1 / fade)
    gl.uniform3f(u.u_snowColor, color[0] / 255, color[1] / 255, color[2] / 255)
    const { level, shallow, deep, deepest, clear, most } = look.water ?? NO_WATER
    gl.uniform4f(u.u_water, level, 1 / deepest, 1 / clear, most)
    gl.uniform3f(u.u_shallow, shallow[0] / 255, shallow[1] / 255, shallow[2] / 255)
    gl.uniform3f(u.u_deep, deep[0] / 255, deep[1] / 255, deep[2] / 255)
    const { minEast, maxEast, minNorth, maxNorth } = this.#projection
    gl.uniform4f(u.u_tintPlace, minEast, maxNorth, 1 / (maxEast - minEast), 1 / (maxNorth - minNorth))
  }

  /** The uniforms that are the same for everything in a frame. */
  #setView(gl: WebGL2RenderingContext, { uniforms: u }: Program) {
    gl.uniformMatrix4fv(u.u_clip, false, this.#clip32)
    if (u.u_cut) gl.uniform2f(u.u_cut, CUT[1] * this.#focus, 1 / ((CUT[1] - CUT[0]) * this.#focus))
    if (u.u_ceiling) gl.uniform1f(u.u_ceiling, this.#ceiling)
    if (u.u_floorsAbove) {
      const cut = this.#floorCut
      gl.uniform1f(u.u_floorsAbove, cut ? Math.max(cut.above, 1e-3) : 0)
      if (cut) {
        const { west, south, cell, columns, rows } = cut.floors
        gl.uniform4f(u.u_floorsPlace, west, south, 1 / (columns * cell), 1 / (rows * cell))
      }
    }
    gl.uniform1f(u.u_tintShare, this.#tintShare)
    this.#setFogUniforms(gl, u)
  }

  #setFogUniforms(gl: WebGL2RenderingContext, u: Program['uniforms']) {
    gl.uniform2f(u.u_fogUse, this.#fog ? 1 : 0, this.#fog?.hide ? 1 : 0)
    if (!this.#fog) return
    const { fog } = this.#fog
    gl.uniform4f(u.u_fogPlace, fog.minEast, fog.minNorth, 1 / (fog.width * fog.cell), 1 / (fog.height * fog.cell))
    gl.uniform4f(u.u_fogColor, CLOUD_COLOR[0] / 255, CLOUD_COLOR[1] / 255, CLOUD_COLOR[2] / 255, FOG_SHADE)
  }

  #updateTint({ gl, tint }: Gpu) {
    if (this.#tint === undefined) return
    gl.activeTexture(gl.TEXTURE5)
    gl.bindTexture(gl.TEXTURE_2D, tint)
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

  #updateFloors({ gl, floors: texture }: Gpu) {
    if (!this.#floorsStale) return
    this.#floorsStale = false
    const floors = this.#floorCut?.floors
    gl.activeTexture(gl.TEXTURE8)
    gl.bindTexture(gl.TEXTURE_2D, texture)
    plainPixels(gl)
    if (floors) {
      // Where there's no floor, nothing is cut.
      const heights = floors.heights.map((h) => (Number.isNaN(h) ? HIGHEST : h))
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, floors.columns, floors.rows, 0, gl.RED, gl.FLOAT, heights)
    } else {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, 1, 1, 0, gl.RED, gl.FLOAT, new Float32Array([HIGHEST]))
    }
    plain(gl, gl.TEXTURE_2D, gl.NEAREST)
  }

  #updateFog({ gl, fog: texture }: Gpu) {
    if (!this.#fogStale) return
    this.#fogStale = false
    if (!this.#fog) {
      // One explored cell, which lets go of the ones there were.
      uploadCells(gl, texture, new Uint8Array([255]), 1, 1)
      this.#fogDrawn = null
      return
    }
    const { fog } = this.#fog
    const { width, height } = fog
    if (this.#fogDrawn?.length !== fog.bits.length) {
      uploadCells(gl, texture, cellBytes(fog, { left: 0, top: 0, right: width, bottom: height }), width, height)
      this.#fogDrawn = fog.bits.slice()
    } else {
      const changed = changedCells(this.#fogDrawn, fog.bits, width, height)
      if (changed) updateCells(gl, texture, cellBytes(fog, changed), changed)
      this.#fogDrawn.set(fog.bits)
    }
  }
}

/** `defines`: what the fragment shader is made with. */
function program(gl: WebGL2RenderingContext, defines: string): Program {
  return { ...link(gl, VERTEX, `#version 300 es\n${defines}${FRAGMENT}`), frame: 0, shown: 0 }
}

/** A picture of one pixel, with a place in the world for a colour. */
function onePixel(gl: WebGL2RenderingContext): { target: WebGLFramebuffer; buffers: WebGLRenderbuffer[] } {
  const target = gl.createFramebuffer()
  gl.bindFramebuffer(gl.FRAMEBUFFER, target)
  const buffers = (
    [
      [gl.RGBA32F, gl.COLOR_ATTACHMENT0],
      [gl.DEPTH_COMPONENT24, gl.DEPTH_ATTACHMENT],
    ] as const
  ).map(([format, at]) => {
    const buffer = gl.createRenderbuffer()
    gl.bindRenderbuffer(gl.RENDERBUFFER, buffer)
    gl.renderbufferStorage(gl.RENDERBUFFER, format, 1, 1)
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, at, gl.RENDERBUFFER, buffer)
    return buffer
  })
  // The host has its own idea of what's bound.
  gl.bindRenderbuffer(gl.RENDERBUFFER, null)
  return { target, buffers }
}

function arrayOf(gl: WebGL2RenderingContext, models: Models, vertices: number): WebGLVertexArrayObject {
  const known = models.arrays.get(vertices)
  if (known) return known
  const array = gl.createVertexArray()
  gl.bindVertexArray(array)
  gl.bindBuffer(gl.ARRAY_BUFFER, models.vertices)
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, models.indices)
  for (let i = 0; i < 3; i++) gl.enableVertexAttribArray(i)
  // Read as they are: others than these, Direct3D needs a converted copy of.
  gl.vertexAttribIPointer(0, 4, gl.UNSIGNED_SHORT, VERTEX_BYTES, vertices)
  gl.vertexAttribIPointer(1, 2, gl.SHORT, VERTEX_BYTES, vertices + 8)
  gl.vertexAttribPointer(2, 2, gl.BYTE, true, VERTEX_BYTES, vertices + NORMAL_OFFSET)
  models.arrays.set(vertices, array)
  return array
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
function* upload(gl: WebGL2RenderingContext, { vertices, indices, textures }: Models, { objects, plain: pictures, sharp }: Loaded, idRows: number, look: ObjectsLook): Slices {
  uploadMaterials(gl, textures.materials, objects.materials)
  uploadRamp(gl, textures.ramp, look.ramp)
  gl.bindTexture(gl.TEXTURE_2D, textures.ids)
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.R32UI, IDS_PER_ROW, idRows)
  plain(gl, gl.TEXTURE_2D, gl.NEAREST)
  yield* uploadBuffer(gl, gl.ARRAY_BUFFER, vertices, objects.vertices)
  objects.vertices = new Uint8Array(0)
  yield* uploadBuffer(gl, gl.ELEMENT_ARRAY_BUFFER, indices, objects.indices)
  objects.indices = new Uint8Array(0)
  yield* uploadCopies(gl, textures.copies, objects.copies)
  objects.copies = new Float32Array(0)
  yield* uploadPictures(gl, textures.sharp, sharp)
  yield* uploadPictures(gl, textures.plain, pictures)
}

type Slices = Generator<void, void, void>

function* uploadBuffer(gl: WebGL2RenderingContext, target: number, buffer: WebGLBuffer, data: Uint8Array): Slices {
  gl.bindBuffer(target, buffer)
  gl.bufferData(target, data.byteLength, gl.STATIC_DRAW)
  for (let at = 0; at < data.length; at += UPLOAD_SLICE) {
    gl.bindBuffer(target, buffer)
    gl.bufferSubData(target, at, data, at, Math.min(UPLOAD_SLICE, data.length - at))
    // Left bound, some of these would get in the way of what MapLibre sends.
    gl.bindBuffer(target, null)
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
function* uploadPictures(gl: WebGL2RenderingContext, texture: WebGLTexture, pictures: Pictures | null): Slices {
  const target = gl.TEXTURE_2D_ARRAY
  // Without any there's still one, as the shader asks for it.
  const { tile, count } = pictures ?? { tile: 1, count: 1 }
  const buffer = gl.createBuffer()
  try {
    // A buffer that's been used for one kind of thing is slow, or refused, for pixels.
    yield* uploadBuffer(gl, gl.PIXEL_UNPACK_BUFFER, buffer, pictures?.data ?? new Uint8Array(4))
    // Not a third time: they're in the buffer, and will be in the texture.
    if (pictures) pictures.data = new Uint8Array(0)
    plainPixels(gl)
    gl.bindTexture(target, texture)
    gl.bindBuffer(gl.PIXEL_UNPACK_BUFFER, buffer)
    gl.texImage3D(target, 0, gl.RGBA8, tile, tile, count, 0, gl.RGBA, gl.UNSIGNED_BYTE, 0)
    // MapLibre's own pictures come straight from memory.
    gl.bindBuffer(gl.PIXEL_UNPACK_BUFFER, null)
  } finally {
    // Also when the map goes away halfway (see `onRemove`).
    gl.deleteBuffer(buffer)
  }
  yield
  gl.bindTexture(target, texture)
  gl.generateMipmap(target)
  gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR)
  gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
  const sharper = gl.getExtension('EXT_texture_filter_anisotropic')
  if (sharper) gl.texParameteri(target, sharper.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(4, gl.getParameter(sharper.MAX_TEXTURE_MAX_ANISOTROPY_EXT)))
}

/** Two texels a material: colour and share, then texture, the alpha of its gaps, whether its
 * back is left out and how much it glows. */
function uploadMaterials(gl: WebGL2RenderingContext, texture: WebGLTexture, materials: number[][]) {
  const rows = Math.max(1, Math.ceil((materials.length * 2) / 1024))
  const data = new Float32Array(rows * 1024 * 4)
  materials.forEach(([layer, r, g, b, clip, share, solid, glow = 0], i) => data.set([r, g, b, share, layer, clip, solid, glow], i * 8))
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
