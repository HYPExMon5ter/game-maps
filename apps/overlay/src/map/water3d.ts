// The water of the 3D views: ponds, tanks and the sea as see-through surfaces at their real
// height, drawn after everything solid. What's above them hides them, and so does the ground
// they run on under, which is what gives a pond its shore.

import { logUiError } from '../lib/errors'
import { loadMesh, type MeshData, type WaterInfo } from '../lib/map3d'
import type { ObjectsLook } from '../lib/objects3d'
import type { Projection } from '../lib/projection'
import { link, type Program } from './program'

/** How much of what's under it the sea of `ObjectsLook.water` hides: the models and pictures
 * down there have its colour already. */
const SEA_COVER = 0.3

/** A map's water: what its pack has, or else its sea, as a sheet all over the map. */
export interface Water {
  color: [number, number, number]
  cover: number
  mesh: () => Promise<MeshData>
}

export function waterOf(gameId: string, water: WaterInfo[] | undefined, sea: ObjectsLook['water'], p: Projection): Water[] {
  if (water) return water.map(({ file, color, cover }) => ({ color, cover, mesh: () => loadMesh(gameId, file) }))
  if (!sea) return []
  const mesh: MeshData = {
    positions: new Uint16Array([0, 0, 0, 65535, 0, 0, 65535, 0, 65535, 0, 0, 65535]),
    normals: new Int8Array(8),
    indices: new Uint16Array([0, 1, 2, 0, 2, 3]),
    min: [p.minEast, sea.level, p.minNorth],
    max: [p.maxEast, sea.level, p.maxNorth],
  }
  return [{ color: sea.shallow, cover: SEA_COVER, mesh: () => Promise.resolve(mesh) }]
}

const VERTEX = `#version 300 es
precision highp float;
uniform mat4 u_clip;
uniform vec3 u_low;
uniform vec3 u_span;
layout(location = 0) in vec3 a_share;
out vec3 v_world;
void main() {
  v_world = u_low + a_share * u_span;
  gl_Position = u_clip * vec4(v_world, 1.0);
}`

const FRAGMENT = `#version 300 es
precision highp float;
uniform vec3 u_eye;
uniform vec4 u_color; // and how much of what's under it it hides from straight above
uniform float u_ceiling; // nothing above this height is drawn
uniform sampler2D u_fog;
uniform vec4 u_fogPlace; // west, south, 1 / width, 1 / height
uniform vec4 u_fogColor; // and how much of it
uniform vec2 u_fogUse; // whether there is any, whether it hides
in vec3 v_world;
out vec4 color;
const vec3 SUN = vec3(-0.4494, 0.7989, 0.3995);
const vec3 SKY = vec3(0.5, 0.72, 0.86);
// Which way the water leans at a corner of the ripples' grid: any, the same every time.
vec2 lean(ivec2 corner) {
  uvec2 h = uvec2(corner) * uvec2(1597334677u, 3812015801u);
  uint n = (h.x ^ h.y) * 1597334677u;
  n = (n ^ (n >> 15u)) * 2246822519u;
  return vec2(n & 0xffffu, n >> 16u) / 32767.5 - 1.0;
}
// How steep ripples of about this length (metres) are here: none where they'd be too small to
// see. The slope of gradient noise: waves that repeat make a pattern all over an open sea.
vec2 ripples(vec2 at, float wave, float pixel) {
  float seen = 1.0 - smoothstep(0.1, 0.35, pixel / wave);
  if (seen <= 0.0) return vec2(0.0);
  vec2 p = at / wave;
  ivec2 i = ivec2(floor(p));
  vec2 f = p - floor(p);
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  vec2 du = 30.0 * f * f * (f * (f - 2.0) + 1.0);
  vec2 a = lean(i), b = lean(i + ivec2(1, 0)), c = lean(i + ivec2(0, 1)), d = lean(i + 1);
  float va = dot(a, f), vb = dot(b, f - vec2(1.0, 0.0)), vc = dot(c, f - vec2(0.0, 1.0)), vd = dot(d, f - 1.0);
  vec2 slope = a + u.x * (b - a) + u.y * (c - a) + u.x * u.y * (a - b - c + d) + du * (u.yx * (va - vb - vc + vd) + vec2(vb, vc) - va);
  return 1.4 * seen * slope;
}
void main() {
  if (v_world.y > u_ceiling) discard;
  float unexplored = 0.0;
  if (u_fogUse.x > 0.0) unexplored = 1.0 - texture(u_fog, (v_world.xz - u_fogPlace.xy) * u_fogPlace.zw).r;
  if (u_fogUse.y > 0.0 && unexplored > 0.5) discard;
  vec3 toEye = normalize(u_eye - v_world);
  vec2 across = fwidth(v_world.xz);
  float pixel = max(across.x, across.y);
  // Each length's grid is turned its own way, so that none of them shows.
  const mat2 SOME = mat2(0.8, 0.6, -0.6, 0.8), MORE = mat2(0.28, 0.96, -0.96, 0.28);
  vec2 slope = 0.055 * SOME * ripples(v_world.xz * SOME, 37.0, pixel) + 0.05 * MORE * ripples(v_world.xz * MORE, 13.0, pixel) + 0.04 * ripples(v_world.xz, 4.7, pixel);
  vec3 n = normalize(vec3(slope.x, 1.0, slope.y));
  // The flatter it's looked at, the more of the sky it mirrors and the less shows through.
  float mirrored = 0.16 + 0.7 * pow(1.0 - abs(dot(n, toEye)), 2.5);
  float glint = pow(max(dot(reflect(-toEye, n), SUN), 0.0), 90.0);
  vec3 c = mix(u_color.rgb, SKY, mirrored) + glint * 0.5;
  float cover = min(1.0, mix(u_color.a, 0.95, mirrored) + glint * 0.5);
  c = mix(c, u_fogColor.rgb, unexplored * u_fogColor.a);
  color = vec4(c * cover, cover);
}`

/** A water's mesh on the graphics card, with what drawing it needs: its arrays aren't kept. */
interface Surface {
  array: WebGLVertexArrayObject
  buffers: WebGLBuffer[]
  min: MeshData['min']
  max: MeshData['max']
  count: number
  type: GLenum
  water: Water
}

/** What a frame's water shares with its models. */
export interface WaterView {
  /** From the game's world (east, up, north) to clip space. */
  clip: Float32Array
  eye: [number, number, number]
  ceiling: number
  /** Sets `u_fog*` of a program. */
  setFog: (uniforms: Program['uniforms']) => void
}

export class WaterSurfaces {
  #waters: Water[]
  #gpu: { gl: WebGL2RenderingContext; program: Program } | null = null
  #surfaces: Surface[] = []

  constructor(waters: Water[]) {
    this.#waters = waters
  }

  /** `loaded` is called whenever there's more to draw. */
  attach(gl: WebGL2RenderingContext, loaded: () => void) {
    if (!this.#waters.length) return
    const gpu = { gl, program: link(gl, VERTEX, FRAGMENT) }
    this.#gpu = gpu
    for (const water of this.#waters) {
      void water.mesh().then(
        (data) => {
          if (this.#gpu !== gpu) return
          this.#surfaces.push(surface(gl, data, water))
          loaded()
        },
        (e) => logUiError(`3D water: ${String(e)}`),
      )
    }
  }

  detach() {
    const gpu = this.#gpu
    this.#gpu = null
    if (!gpu) return
    for (const { array, buffers } of this.#surfaces) {
      gpu.gl.deleteVertexArray(array)
      for (const buffer of buffers) gpu.gl.deleteBuffer(buffer)
    }
    this.#surfaces = []
    gpu.gl.deleteProgram(gpu.program.program)
  }

  /** Over what's been drawn so far, whose depth has to be there still. */
  draw({ clip, eye, ceiling, setFog }: WaterView) {
    if (!this.#gpu || !this.#surfaces.length) return
    const { gl, program } = this.#gpu
    const u = program.uniforms
    gl.useProgram(program.program)
    gl.uniformMatrix4fv(u.u_clip, false, clip)
    gl.uniform3fv(u.u_eye, eye)
    gl.uniform1f(u.u_ceiling, ceiling)
    setFog(u)
    gl.enable(gl.BLEND)
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
    gl.depthMask(false)
    gl.disable(gl.CULL_FACE)
    for (const { array, min, max, count, type, water } of this.#surfaces) {
      if (min[1] > ceiling) continue
      const [r, g, b] = water.color
      gl.uniform4f(u.u_color, r / 255, g / 255, b / 255, water.cover)
      gl.uniform3fv(u.u_low, min)
      gl.uniform3f(u.u_span, max[0] - min[0], max[1] - min[1], max[2] - min[2])
      gl.bindVertexArray(array)
      gl.drawElements(gl.TRIANGLES, count, type, 0)
    }
    gl.bindVertexArray(null)
    gl.depthMask(true)
    gl.disable(gl.BLEND)
  }
}

function surface(gl: WebGL2RenderingContext, data: MeshData, water: Water): Surface {
  const array = gl.createVertexArray()
  const positions = gl.createBuffer()
  const indices = gl.createBuffer()
  gl.bindVertexArray(array)
  gl.bindBuffer(gl.ARRAY_BUFFER, positions)
  gl.bufferData(gl.ARRAY_BUFFER, data.positions, gl.STATIC_DRAW)
  gl.enableVertexAttribArray(0)
  gl.vertexAttribPointer(0, 3, gl.UNSIGNED_SHORT, true, 0, 0)
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indices)
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, data.indices, gl.STATIC_DRAW)
  gl.bindVertexArray(null)
  gl.bindBuffer(gl.ARRAY_BUFFER, null)
  const type = data.indices instanceof Uint32Array ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT
  return { array, buffers: [positions, indices], min: data.min, max: data.max, count: data.indices.length, type, water }
}
