// The underground 3D view: caves and bunkers as the game's own collision meshes, or rooms with
// the game's own models in them, with the player, other players, pins and the route at their
// real heights.
//
// Loaded on demand (three.js is only fetched once 3D is turned on) and drawn only when
// something changes: the camera moving, a snapshot, a setting. There is no render loop.
//
// Scene axes: x = east, y = up, z = south (three.js is right-handed with y up, so north
// is -z). Meshes keep the game's axes and get there by their object matrix; three.js
// turns the face culling around for the mirroring that involves.

import {
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  Color,
  CurvePath,
  DoubleSide,
  LineCurve3,
  Matrix3,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MOUSE,
  PerspectiveCamera,
  PlaneGeometry,
  Raycaster,
  Scene,
  ShaderMaterial,
  SRGBColorSpace,
  Sprite,
  SpriteMaterial,
  Texture,
  TubeGeometry,
  Vector2,
  Vector3,
  WebGLRenderer,
  type Object3D,
} from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { alongView, bearingPitch, flySpeed, keepInside, lookedAround, viewDirection, type Thrust } from '../lib/fly'
import { NO_PADDING, type Insets } from '../lib/layout'
import { CaveBadgeLayout, caveBadgeSize } from './caveBadges'
import { caveViewport, frameDistance } from './caveFraming'
import { floorAt, type AreaInfo, type MeshData, type MeshInfo } from '../lib/map3d'
import type { Projection } from '../lib/projection'
import type { Vec3 } from '../lib/protocol'
import { MOVE_COLORS, moveRuns, type TrackPath } from '../lib/route'
import type { FlyCamera } from './fly'
import type { FloorCut, ModelsRenderer } from './models3d'

export interface PinMarker {
  id: string
  name: string
  position: Vec3
  /** Badge image (see `renderBadge`), shared by pins that look the same. */
  badge: string
  color: string
  rank: number
  /** Multiplies the badge's size. */
  scale: number
  found: boolean
  focused: boolean
}

export interface PlayerMarker {
  id: string
  name: string
  color: string
  position: Vec3
}

export interface LocalMarker {
  position: Vec3
  /** Compass heading in degrees (clockwise from north), when known. */
  heading: number | null
}

export interface CameraHandlers {
  /** The user started moving the camera. */
  interact?: () => void
  /** The camera stopped moving. */
  moveEnd?: () => void
  /** The camera was put somewhere: flying there ends. */
  placed?: () => void
}

export interface Pick {
  kind: 'pin' | 'player' | 'local' | 'ground'
  id?: string
  /** World position (game axes). */
  position: Vec3
}

/** Heights the mesh colors run between (scene y), and the floor/wall look. */
const FLOOR_HIGH = new Color('#f3d298')
const FLOOR_MID = new Color('#ce9866')
const FLOOR_LOW = new Color('#629da8')
const WALL = new Color('#506274')
/** Meters between the floors' contour lines (as on the 2D map). */
const CONTOUR_STEP = 2.5
const BACKGROUND = '#0d1116'

/** Badge size on screen (CSS pixels), as on the 2D map at mid zoom. */
const PIN_PX = 26
const PLAYER_PX = 34
const FRIEND_PX = 16
const TARGET_PADDING = 6
/** How steeply a cave picked from the list is shown (radians from straight down). */
const FRAME_TILT = 0.75
/** Camera distance factor per zoom key step. */
const ZOOM_STEP = 1.4
/** How far the camera may look down and up while flying (degrees from straight down). Not quite
 * straight down, which leaves which way it faces undefined. */
const LEAST_PITCH = 0.5
const MOST_PITCH = 150
/** The camera's distance to what it looks at counts as a height above the ground this many times
 * smaller, for how fast it flies (see `flySpeed`): it looks at a place from further away than
 * it is above the ground. */
const DISTANCE_PER_HEIGHT = 3
/** How far the camera may fly outside of all the places there are, as a share of their size. */
const BEYOND_PLACES = 0.25
/** Route tube radius (meters) and lift above the floor. */
const ROUTE_RADIUS = 0.35
const ROUTE_LIFT = 0.6
/** Squared distance (5 cm) a marker has to move before the scene is drawn again. */
const MOVED_SQ = 0.05 ** 2
/** Degrees the player has to turn before it is. */
const TURNED = 0.25

function turned(from: number | null, to: number | null): boolean {
  if (from === null || to === null) return from !== to
  const d = Math.abs(from - to) % 360
  return Math.min(d, 360 - d) >= TURNED
}

const vertexShader = /* glsl */ `
  varying vec3 vWorld;
  void main() {
    vec4 w = modelMatrix * vec4(position, 1.0);
    vWorld = w.xyz;
    gl_Position = projectionMatrix * viewMatrix * w;
  }
`

/** Cave meshes: also their smooth normals, octahedral-encoded in the game's axes, and their
 * own colors when they have them (`USE_COLOR`). */
const meshVertexShader = /* glsl */ `
  attribute vec2 octNormal;
  uniform mat3 uAxes;
  varying vec3 vWorld;
  varying vec3 vNormal;
  #ifdef USE_COLOR
  varying vec3 vOwn;
  #endif
  void main() {
    vec3 n = vec3(octNormal, 1.0 - abs(octNormal.x) - abs(octNormal.y));
    if (n.z < 0.0) n.xy = (1.0 - abs(n.yx)) * vec2(n.x >= 0.0 ? 1.0 : -1.0, n.y >= 0.0 ? 1.0 : -1.0);
    vNormal = uAxes * normalize(n);
    #ifdef USE_COLOR
    vOwn = color;
    #endif
    vec4 w = modelMatrix * vec4(position, 1.0);
    vWorld = w.xyz;
    gl_Position = projectionMatrix * viewMatrix * w;
  }
`

const fragmentShader = /* glsl */ `
  #define CONTOUR ${CONTOUR_STEP.toFixed(1)}
  uniform float uClip;
  uniform float uLow;
  uniform float uHigh;
  uniform vec3 uFloorHigh;
  uniform vec3 uFloorMid;
  uniform vec3 uFloorLow;
  uniform vec3 uWall;
  varying vec3 vWorld;
  varying vec3 vNormal;
  #ifdef USE_COLOR
  varying vec3 vOwn;
  #endif
  void main() {
    if (vWorld.y > uClip) discard;
    // The face's own normal, turned to face the camera (only front faces are drawn,
    // and they face into the cave)...
    vec3 face = normalize(cross(dFdx(vWorld), dFdy(vWorld)));
    if (dot(face, cameraPosition - vWorld) < 0.0) face = -face;
    // ...smoothed with the vertex normals, which hide the simplified mesh's facets.
    // Where the two differ a lot (a box's corner, a step) the edge stays sharp.
    vec3 smoothed = normalize(vNormal);
    if (dot(smoothed, face) < 0.0) smoothed = -smoothed;
    vec3 n = normalize(mix(face, smoothed, smoothstep(0.62, 0.92, dot(smoothed, face))));
    float floorness = smoothstep(0.45, 0.8, n.y);
    #ifdef USE_COLOR
    // The surfaces' own colors (sRGB), walls a shade darker.
    vec3 base = pow(vOwn, vec3(2.2)) * mix(0.75, 1.0, floorness);
    #else
    // Height colors everything, walls included, so levels read from any angle.
    float t = clamp((vWorld.y - uLow) / max(uHigh - uLow, 1.0), 0.0, 1.0);
    vec3 heightColor = t > 0.5 ? mix(uFloorMid, uFloorHigh, t * 2.0 - 1.0) : mix(uFloorLow, uFloorMid, t * 2.0);
    // Walls a shade darker than the floors they rise from.
    vec3 base = mix(mix(uWall, heightColor, 0.42), heightColor, floorness);
    #endif
    // Contour lines on the floors, every few meters, as on the 2D map.
    float d = abs(fract(vWorld.y / CONTOUR + 0.5) - 0.5) * CONTOUR;
    float w = max(fwidth(vWorld.y), 0.02);
    // Fade subpixel contours before they merge into dark bands in the overview.
    float contour = (1.0 - smoothstep(w * 0.25, w * 1.1, d)) * (1.0 - smoothstep(0.18, 0.5, w / CONTOUR));
    base *= 1.0 - 0.33 * floorness * contour;
    // Separate the floor, rock faces and cut edge in the same pass. The
    // uniforms are linear Three.js colors, converted to display space once.
    float key = max(dot(n, normalize(vec3(0.65, 0.8, 0.4))), 0.0);
    float fill = max(dot(n, normalize(vec3(-0.45, 0.16, -0.7))), 0.0);
    vec3 light = vec3(0.28, 0.31, 0.36) + 0.13 * n.y + vec3(0.78, 0.73, 0.65) * key + vec3(0.14, 0.19, 0.25) * fill;
    float edge = 1.0 - smoothstep(0.0, max(0.3, w), uClip - vWorld.y);
    gl_FragColor = vec4(base * light + edge * vec3(0.28, 0.31, 0.33), 1.0);
    #include <colorspace_fragment>
  }
`

/** Water surfaces: translucent blue, brighter where seen at a glance (Fresnel). */
const waterFragmentShader = /* glsl */ `
  uniform float uClip;
  varying vec3 vWorld;
  void main() {
    if (vWorld.y > uClip) discard;
    float facing = abs(normalize(cameraPosition - vWorld).y);
    vec3 deep = vec3(0.12, 0.42, 0.66);
    vec3 sky = vec3(0.55, 0.8, 0.95);
    gl_FragColor = vec4(mix(sky, deep, facing), mix(0.85, 0.55, facing));
  }
`

/** The ground over the caves: faint, shaded so its hills and valleys read. */
const groundFragmentShader = /* glsl */ `
  varying vec3 vWorld;
  void main() {
    vec3 n = normalize(cross(dFdx(vWorld), dFdy(vWorld)));
    if (n.y < 0.0) n = -n;
    float light = 0.35 + 0.65 * max(dot(n, normalize(vec3(0.35, 0.85, 0.4))), 0.0);
    // Fainter where it's seen edge-on, where it would otherwise pile up into sheets.
    float facing = abs(dot(n, normalize(cameraPosition - vWorld)));
    gl_FragColor = vec4(vec3(0.62, 0.72, 0.64) * light, 0.16 * smoothstep(0.05, 0.5, facing));
  }
`

const NORTH_IS_BACK = new Matrix4().makeScale(1, 1, -1)

/** The scene axes for a game's world axes, as a matrix (game xyz -> scene xyz). */
function axesMatrix(p: Projection): Matrix4 {
  const col = { x: 0, y: 1, z: 2 } as const
  const m = new Matrix4().set(0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1)
  const e = m.elements // column-major
  e[col[p.east] * 4 + 0] = 1 // scene x = east
  e[col[p.up] * 4 + 1] = 1 // scene y = up
  e[col[p.north] * 4 + 2] = -1 // scene z = -north
  return m
}

interface CavePin {
  sprite: Sprite
  badge: SpriteMaterial
  dot: SpriteMaterial
  scale: number
  focused: boolean
}

interface LoadedMesh {
  info: MeshInfo
  mesh: Mesh<BufferGeometry, ShaderMaterial>
  /** Scene y range of the mesh (its colors run across it). */
  low: number
  high: number
}

export class Cave3D implements FlyCamera {
  readonly canvas: HTMLCanvasElement
  #renderer: WebGLRenderer
  #scene = new Scene()
  #camera = new PerspectiveCamera(45, 1, 0.5, 12000)
  #insets = NO_PADDING
  #view = { x: 1, y: 1 }
  #controls: OrbitControls
  #projection: Projection
  #axes: Matrix4
  #meshes = new Map<string, LoadedMesh>()
  #clip = Infinity
  /** With no height to cut at, how far above what the camera looks at to cut (null: nowhere). */
  #aboveTarget: number | null = null
  /** How far under the clip height pins still show (null: all the way down). */
  #pinsUnder: number | null = null
  /** What's cut away over a floor that rises and falls, as well (see `setFloorCut`). */
  #floorCut: FloorCut | null = null
  #frame = 0
  #raycaster = new Raycaster()
  #textures = new Map<string, Texture>()
  /** Pin materials, shared by the pins that look the same. */
  #pinMaterials = new Map<string, SpriteMaterial>()
  #pins = new Map<string, CavePin>()
  #layout = new CaveBadgeLayout()
  #layoutDirty = true
  #pinSize = 1
  #focusSize = 1
  #declutter = true
  #players = new Map<string, { dot: Sprite; label: Sprite; key: string }>()
  #local: { arrow: Sprite; heading: number | null; drawn: boolean } | null = null
  #target: Sprite | null = null
  #targetPx = PIN_PX + TARGET_PADDING
  /** The route's tubes, by what they show. */
  #route = new Map<string, Mesh<TubeGeometry, MeshBasicMaterial>>()
  #ground: Mesh | null = null
  #groundVisible = true
  #water = new Map<string, Mesh<BufferGeometry, ShaderMaterial>>()
  #models: ModelsRenderer | null = null
  /** From the models' axes to clip space, worked out again for every frame. */
  #modelClip = { matrix: new Matrix4(), elements: new Float64Array(16) }
  #disposed = false
  #handlers: CameraHandlers = {}
  /** Where the camera may fly (scene axes). */
  #bounds: { min: number[]; max: number[] } | null = null

  constructor(container: HTMLElement, projection: Projection) {
    this.#projection = projection
    this.#axes = axesMatrix(projection)
    this.#renderer = new WebGLRenderer({ antialias: true, powerPreference: 'high-performance' })
    this.#renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    this.#renderer.setClearColor(BACKGROUND)
    this.canvas = this.#renderer.domElement
    this.canvas.style.display = 'block'
    container.appendChild(this.canvas)
    // three.js gives a new context everything it needs with the next draw, but nothing
    // here draws on its own.
    this.canvas.addEventListener('webglcontextrestored', () => {
      // Those have to be sent to it once more.
      this.#models?.detach()
      this.#models?.load()
      this.#attachModels()
      this.requestRender()
    })

    const c = new OrbitControls(this.#camera, this.canvas)
    // As on the surface: drag moves (Shift-drag turns around the middle of the view), the wheel
    // zooms to the cursor. Right-drag looks around (see `lookWithMouse`).
    c.mouseButtons = { LEFT: MOUSE.PAN, MIDDLE: MOUSE.DOLLY, RIGHT: null }
    c.screenSpacePanning = false
    c.zoomToCursor = true
    c.rotateSpeed = 0.5
    c.enableDamping = false
    // Looking around, the camera may look up as well: its target is then above it.
    c.maxPolarAngle = (MOST_PITCH * Math.PI) / 180
    c.minDistance = 4
    c.maxDistance = 3000
    c.keys = { LEFT: '', UP: '', RIGHT: '', BOTTOM: '' }
    c.addEventListener('change', () => {
      this.#layoutDirty = true
      this.requestRender()
    })
    c.addEventListener('start', () => this.#handlers.interact?.())
    c.addEventListener('end', () => this.#handlers.moveEnd?.())
    this.#controls = c
    this.#camera.position.set(0, 300, 300)
    c.target.set(0, 0, 0)
    c.update()
  }

  setHandlers(handlers: CameraHandlers) {
    this.#handlers = handlers
  }

  /** Scene position of a world position. */
  toScene(p: Vec3): Vector3 {
    const pr = this.#projection
    return new Vector3(p[pr.east], p[pr.up], -p[pr.north])
  }

  toWorld(v: Vector3): Vec3 {
    const pr = this.#projection
    const out: Vec3 = { x: 0, y: 0, z: 0 }
    out[pr.east] = v.x
    out[pr.up] = v.y
    out[pr.north] = -v.z
    return out
  }

  /** Keeps the camera from flying far outside of these places. */
  setBounds(areas: AreaInfo[]) {
    if (!areas.length) return void (this.#bounds = null)
    const min = [Infinity, Infinity, Infinity]
    const max = [-Infinity, -Infinity, -Infinity]
    for (const { min: lo, max: hi } of areas) {
      for (const corner of [this.toScene({ x: lo[0], y: lo[1], z: lo[2] }), this.toScene({ x: hi[0], y: hi[1], z: hi[2] })]) {
        corner.toArray().forEach((v, i) => {
          min[i] = Math.min(min[i], v)
          max[i] = Math.max(max[i], v)
        })
      }
    }
    const margin = Math.max(...max.map((v, i) => v - min[i])) * BEYOND_PLACES
    this.#bounds = { min: min.map((v) => v - margin), max: max.map((v) => v + margin) }
  }

  setInsets(insets: Insets) {
    this.#insets = insets
    this.resize(this.canvas.clientWidth, this.canvas.clientHeight)
  }

  resize(width: number, height: number) {
    if (width <= 0 || height <= 0) return
    this.#renderer.setSize(width, height, false)
    this.canvas.style.width = `${width}px`
    this.canvas.style.height = `${height}px`
    this.#view = caveViewport(this.#camera, width, height, this.#insets)
    this.#models?.measure()
    this.#rescaleMarkers()
    this.requestRender()
  }

  hasMesh(id: string) {
    return this.#meshes.has(id)
  }

  addMesh(info: MeshInfo, data: MeshData) {
    if (this.#disposed || this.#meshes.has(info.id)) return
    const geometry = new BufferGeometry()
    geometry.setAttribute('position', new BufferAttribute(data.positions, 3, true))
    geometry.setAttribute('octNormal', new BufferAttribute(data.normals, 2, true))
    geometry.setIndex(new BufferAttribute(data.indices, 1))
    if (data.colors) geometry.setAttribute('color', new BufferAttribute(data.colors, 3, true))
    // Quantized positions span the unit cube; the object matrix places them.
    const span = data.max.map((v, i) => Math.max(v - data.min[i], 1e-6))
    const place = new Matrix4().makeTranslation(data.min[0], data.min[1], data.min[2]).multiply(new Matrix4().makeScale(span[0], span[1], span[2]))
    const lo = this.toScene({ x: data.min[0], y: data.min[1], z: data.min[2] })
    const hi = this.toScene({ x: data.max[0], y: data.max[1], z: data.max[2] })
    const low = Math.min(lo.y, hi.y)
    const high = Math.max(lo.y, hi.y)
    const material = new ShaderMaterial({
      vertexShader: meshVertexShader,
      fragmentShader,
      vertexColors: data.colors !== undefined,
      uniforms: {
        uAxes: { value: new Matrix3().setFromMatrix4(this.#axes) },
        uClip: { value: this.#clip },
        uLow: { value: low },
        uHigh: { value: high },
        uFloorHigh: { value: FLOOR_HIGH },
        uFloorMid: { value: FLOOR_MID },
        uFloorLow: { value: FLOOR_LOW },
        uWall: { value: WALL },
      },
    })
    const mesh = new Mesh(geometry, material)
    mesh.matrixAutoUpdate = false
    mesh.matrix.copy(this.#axes).multiply(place)
    mesh.matrixWorldNeedsUpdate = true
    geometry.computeBoundingSphere()
    geometry.computeBoundingBox()
    this.#scene.add(mesh)
    this.#meshes.set(info.id, { info, mesh, low, high })
    this.requestRender()
  }

  /** The game's own models, and the water among them: this view's from here on. */
  setModels(models: ModelsRenderer) {
    if (this.#disposed) return models.dispose()
    this.#dropModels()
    this.#models = models
    models.setCeiling(this.#clip)
    models.setFloorCut(this.#floorCut)
    this.#attachModels()
    this.requestRender()
  }

  load() {
    this.#models?.load()
  }

  /** Lets go of the models until the next `load`. */
  release() {
    this.#models?.release()
  }

  #attachModels() {
    // three.js has used nothing older than WebGL 2 for years.
    this.#models?.attach(this.#renderer.getContext() as WebGL2RenderingContext, { canvas: this.canvas, requestRender: () => this.requestRender() })
    this.#renderer.resetState()
  }

  #dropModels() {
    this.#models?.detach()
    this.#models?.dispose()
    this.#models = null
  }

  /** An area's water surfaces, drawn over its floors (after them, without hiding them). */
  addWater(id: string, data: MeshData) {
    if (this.#disposed || this.#water.has(id)) return
    const geometry = new BufferGeometry()
    geometry.setAttribute('position', new BufferAttribute(data.positions, 3, true))
    geometry.setIndex(new BufferAttribute(data.indices, 1))
    const span = data.max.map((v, i) => Math.max(v - data.min[i], 1e-6))
    const place = new Matrix4().makeTranslation(data.min[0], data.min[1], data.min[2]).multiply(new Matrix4().makeScale(span[0], span[1], span[2]))
    const material = new ShaderMaterial({
      vertexShader,
      fragmentShader: waterFragmentShader,
      uniforms: { uClip: { value: this.#clip } },
      transparent: true,
      depthWrite: false,
      side: DoubleSide,
    })
    const mesh = new Mesh(geometry, material)
    mesh.matrixAutoUpdate = false
    mesh.matrix.copy(this.#axes).multiply(place)
    mesh.matrixWorldNeedsUpdate = true
    mesh.renderOrder = 1
    geometry.computeBoundingSphere()
    this.#scene.add(mesh)
    this.#water.set(id, mesh)
    this.requestRender()
  }

  /** A translucent ground surface for orientation, from a heightmap (row 0 north). */
  setGround(heights: Float32Array | null, size: number, west: number, east: number, south: number, north: number) {
    if (this.#disposed) return
    if (this.#ground) {
      this.#scene.remove(this.#ground)
      this.#ground.geometry.dispose()
      ;(this.#ground.material as ShaderMaterial).dispose()
      this.#ground = null
    }
    if (heights) {
      const g = new PlaneGeometry(east - west, north - south, size - 1, size - 1)
      g.rotateX(-Math.PI / 2) // lies flat; row 0 of the plane is at -z, north
      const pos = g.getAttribute('position') as BufferAttribute
      for (let i = 0; i < pos.count; i++) pos.setY(i, heights[i])
      g.translate((west + east) / 2, 0, -(south + north) / 2)
      const m = new ShaderMaterial({ vertexShader, fragmentShader: groundFragmentShader, transparent: true, depthWrite: false, side: DoubleSide })
      this.#ground = new Mesh(g, m)
      this.#ground.renderOrder = 1
      this.#ground.visible = this.#groundVisible
      this.#scene.add(this.#ground)
    }
    this.requestRender()
  }

  setGroundVisible(visible: boolean) {
    this.#groundVisible = visible
    if (this.#ground && this.#ground.visible !== visible) {
      this.#ground.visible = visible
      this.requestRender()
    }
  }

  /**
   * Hides everything above this world height (null: nothing hidden). Without a height, what's
   * `aboveTarget` over what the camera looks at, wherever it goes. Pins more than `pinsUnder`
   * below that height hide too (null: none): they're on a floor further down, which the floor
   * in view hides, but pins are drawn over everything.
   */
  setClip(height: number | null, aboveTarget: number | null = null, pinsUnder: number | null = null) {
    this.#aboveTarget = height === null ? aboveTarget : null
    const under = pinsUnder !== this.#pinsUnder
    this.#pinsUnder = pinsUnder
    if (under) this.#layoutDirty = true
    if (this.#cutAt(height ?? this.#overTarget()) || under) this.requestRender()
  }

  /** Whether a pin is on a floor below the one in view (see `setClip`). */
  #underFloor(p: Vector3): boolean {
    return this.#pinsUnder !== null && Number.isFinite(this.#clip) && p.y < this.#clip - this.#pinsUnder
  }

  /** Cuts the models and pins away more than `above` over the floor below them, wherever the
   * floor rises and falls (null: only at the clip height). */
  setFloorCut(cut: FloorCut | null) {
    if (cut?.floors === this.#floorCut?.floors && cut?.above === this.#floorCut?.above) return
    this.#floorCut = cut
    this.#models?.setFloorCut(cut)
    this.#layoutDirty = true
    this.requestRender()
  }

  /** Whether a place in the scene is cut away. */
  #cutAway(p: Vector3): boolean {
    if (p.y > this.#clip) return true
    const cut = this.#floorCut
    if (!cut) return false
    const floor = floorAt(cut.floors, p.x, -p.z)
    return !Number.isNaN(floor) && p.y > floor + cut.above
  }

  /** Whole units, so that moving about doesn't lay out the pins again all the time. */
  #overTarget(): number {
    return this.#aboveTarget === null ? Infinity : Math.round(this.#controls.target.y) + this.#aboveTarget
  }

  /** Says whether that's another height: it's drawn so with the next frame. */
  #cutAt(clip: number): boolean {
    if (clip === this.#clip) return false
    this.#clip = clip
    for (const m of this.#meshes.values()) m.mesh.material.uniforms.uClip.value = clip
    for (const w of this.#water.values()) w.material.uniforms.uClip.value = clip
    this.#models?.setCeiling(clip)
    this.#layoutDirty = true
    return true
  }

  /** Moves the camera to look at an area from above at an angle, at the floor its way in leads
   * onto if it says which. */
  frame({ min, max, floor }: AreaInfo) {
    const a = this.toScene({ x: min[0], y: min[1], z: min[2] })
    const b = this.toScene({ x: max[0], y: max[1], z: max[2] })
    const center = a.clone().add(b).multiplyScalar(0.5)
    if (floor !== undefined) center.y = floor
    const d = frameDistance(a, b, FRAME_TILT, this.#controls.getAzimuthalAngle(), this.#view)
    this.lookAt(center, d, FRAME_TILT)
  }

  /**
   * Points the camera at a spot from `distance` away, keeping the direction it looks
   * from; `tilt` (radians from straight down) resets how steeply.
   */
  lookAt(target: Vector3, distance?: number, tilt?: number) {
    const c = this.#controls
    const offset = this.#camera.position.clone().sub(c.target)
    const azimuth = Math.atan2(offset.x, offset.z)
    const polar = tilt ?? Math.acos(Math.min(Math.max(offset.y / (offset.length() || 1), -1), 1))
    const d = distance ?? offset.length()
    this.#handlers.placed?.()
    c.target.copy(target)
    this.#camera.position.copy(target).add(new Vector3(Math.sin(polar) * Math.sin(azimuth), Math.cos(polar), Math.sin(polar) * Math.cos(azimuth)).multiplyScalar(d))
    c.update()
    this.requestRender()
  }

  /** Turns the camera to look straight down (north up) or at an angle, around the same spot. */
  setTilt(view: 'top' | 'angled') {
    const c = this.#controls
    const d = this.distance
    this.#handlers.placed?.()
    if (view === 'top') {
      // Straight down would leave the turn undefined: a hair off it, north up.
      this.#camera.position.copy(c.target).add(new Vector3(0, d, 0.001 * d))
      c.update()
      this.requestRender()
    } else {
      this.lookAt(c.target.clone(), d, FRAME_TILT)
    }
  }

  /** Moves the camera toward its target (positive steps) or away, as the zoom keys do. */
  zoomBy(steps: number) {
    const c = this.#controls
    const offset = this.#camera.position.clone().sub(c.target)
    const d = Math.min(Math.max(offset.length() * ZOOM_STEP ** -steps, c.minDistance), c.maxDistance)
    this.#camera.position.copy(c.target).addScaledVector(offset.normalize(), d)
    c.update()
    this.requestRender()
  }

  /** Moves the view over the ground by screen pixels, as dragging it the other way does. */
  pan(right: number, up: number) {
    const c = this.#controls
    const offset = this.#camera.position.clone().sub(c.target)
    const azimuth = Math.atan2(offset.x, offset.z)
    // What a pixel covers in the middle of the view.
    const k = (2 * offset.length()) / this.#camera.projectionMatrix.elements[5] / this.canvas.clientHeight
    const move = new Vector3(Math.cos(azimuth) * right - Math.sin(azimuth) * up, 0, -Math.sin(azimuth) * right - Math.cos(azimuth) * up).multiplyScalar(k)
    this.#handlers.interact?.()
    this.follow(c.target.clone().add(move))
    this.#handlers.moveEnd?.()
  }

  // --- flying (see `fly.ts`) ---------------------------------------------------------

  /** Where the camera looks. */
  #looking() {
    const d = this.#controls.target.clone().sub(this.#camera.position)
    return bearingPitch({ east: d.x, north: -d.z, up: d.y })
  }

  speed(): number {
    // Nearer to what it looks at, the view is of less.
    return flySpeed(this.distance / DISTANCE_PER_HEIGHT, this.#controls.minDistance)
  }

  fly(by: Thrust) {
    const { bearing, pitch } = this.#looking()
    const way = alongView(bearing, pitch, by)
    const at = this.#camera.position
    const step = new Vector3(way.east, way.up, -way.north)
    if (this.#bounds) step.fromArray(keepInside(at.toArray(), step.toArray(), this.#bounds.min, this.#bounds.max)).sub(at)
    at.add(step)
    this.#controls.target.add(step)
    this.#controls.update()
  }

  look(turn: number, tilt: number) {
    const now = this.#looking()
    const { bearing, pitch } = lookedAround(now.bearing, now.pitch, turn, tilt, LEAST_PITCH, MOST_PITCH)
    const d = viewDirection(bearing, pitch)
    const distance = this.distance
    this.#controls.target.copy(this.#camera.position).add(new Vector3(d.east, d.up, -d.north).multiplyScalar(distance))
    this.#controls.update()
  }

  started() {
    this.#handlers.interact?.()
  }

  stopped() {
    this.#handlers.moveEnd?.()
  }

  /** Keeps the camera's offset while its target moves (following a player). */
  follow(target: Vector3) {
    const c = this.#controls
    const delta = target.clone().sub(c.target)
    if (delta.lengthSq() < 0.0004) return
    c.target.add(delta)
    this.#camera.position.add(delta)
    c.update()
    this.requestRender()
  }

  /** How far the camera is from what it looks at. */
  get distance(): number {
    return this.#camera.position.distanceTo(this.#controls.target)
  }

  get target(): Vector3 {
    return this.#controls.target.clone()
  }

  // --- markers ----------------------------------------------------------------------

  /** Sets the badge images pins refer to (by badge key). */
  setBadge(key: string, image: ImageData) {
    if (this.#disposed || this.#textures.has(key)) return
    const canvas = document.createElement('canvas')
    canvas.width = image.width
    canvas.height = image.height
    canvas.getContext('2d')!.putImageData(image, 0, 0)
    const t = new CanvasTexture(canvas)
    t.colorSpace = SRGBColorSpace
    this.#textures.set(key, t)
  }

  setPins(pins: PinMarker[], size: number, focusSize: number, declutter: boolean) {
    this.#pinSize = size
    this.#focusSize = focusSize
    this.#declutter = declutter
    const next = new Map<string, CavePin>()
    for (const p of [...pins].sort((a, b) => Number(b.focused) - Number(a.focused) || Number(a.found) - Number(b.found) || a.rank - b.rank)) {
      const texture = this.#textures.get(p.badge)
      if (!texture) continue
      const badge = this.#pinMaterial(`${p.badge}|${p.found}|${p.focused}`, texture, p)
      const dotKey = `dot:${p.color}`
      const dot = this.#pinMaterial(`${dotKey}|${p.found}`, this.#texture(dotKey, () => dotCanvas(p.color)), p)
      const sprite = this.#pins.get(p.id)?.sprite ?? new Sprite(badge)
      sprite.userData = { kind: 'pin', id: p.id, name: p.name }
      sprite.position.copy(this.toScene(p.position))
      if (!sprite.parent) this.#scene.add(sprite)
      next.set(p.id, { sprite, badge, dot, scale: p.scale, focused: p.focused })
    }
    for (const [id, entry] of this.#pins) if (!next.has(id)) this.#scene.remove(entry.sprite)
    this.#pins = next
    this.#layoutDirty = true
    this.requestRender()
  }

  #layoutPins() {
    this.#layoutDirty = false
    const camera = this.#camera
    camera.updateMatrixWorld()
    const halfW = this.canvas.clientWidth / 2
    const halfH = this.canvas.clientHeight / 2
    const px = caveBadgeSize(halfH * camera.projectionMatrix.elements[5] / this.distance, this.#pinSize, this.#focusSize)
    this.#targetPx = px.focused + TARGET_PADDING
    if (this.#target) this.#scaleSprite(this.#target, this.#targetPx)
    const screen = new Vector3()
    this.#layout.clear()
    for (const { sprite, badge, dot, scale, focused } of this.#pins.values()) {
      const size = focused ? px.focused : px.badge * scale
      screen.copy(sprite.position).project(camera)
      const x = screen.x * halfW
      const y = screen.y * halfH
      sprite.visible = !this.#cutAway(sprite.position) && !this.#underFloor(sprite.position) && Math.abs(screen.z) <= 1 && Math.abs(x) <= halfW + size && Math.abs(y) <= halfH + size
      if (!sprite.visible) continue
      const full = !this.#declutter || this.#layout.place(x, y, size, focused)
      sprite.material = full ? badge : dot
      sprite.renderOrder = focused ? 10 : full ? 3 : 2
      this.#scaleSprite(sprite, full ? size : px.dot)
    }
  }

  #pinMaterial(key: string, map: Texture, look: PinMarker): SpriteMaterial {
    let m = this.#pinMaterials.get(key)
    if (!m) {
      m = new SpriteMaterial({
        map,
        sizeAttenuation: false,
        transparent: true,
        depthWrite: false,
        opacity: look.found && !look.focused ? 0.45 : 1,
        // Cut away whole pins in the layout pass. Rock faces must not slice a clickable badge in half.
        depthTest: false,
      })
      this.#pinMaterials.set(key, m)
    }
    return m
  }

  setLocal(local: LocalMarker | null) {
    if (!local) {
      if (this.#local) {
        this.#scene.remove(this.#local.arrow)
        this.#local.arrow.material.dispose()
        this.#local = null
        this.requestRender()
      }
      return
    }
    if (!this.#local) {
      const material = new SpriteMaterial({ map: this.#texture('local', arrowCanvas), sizeAttenuation: false, depthTest: false, transparent: true })
      const arrow = new Sprite(material)
      arrow.renderOrder = 20
      arrow.userData = { kind: 'local' }
      this.#scaleSprite(arrow, PLAYER_PX)
      this.#scene.add(arrow)
      this.#local = { arrow, heading: null, drawn: false }
    }
    // Snapshots come many times a second, most with the player where they were: drawing
    // the whole cave again for each would keep the graphics card busy for nothing.
    const at = this.toScene(local.position)
    at.y += 1
    const arrow = this.#local.arrow
    if (this.#local.drawn && arrow.position.distanceToSquared(at) < MOVED_SQ && !turned(this.#local.heading, local.heading)) return
    this.#local.drawn = true
    arrow.position.copy(at)
    this.#local.heading = local.heading
    this.requestRender()
  }

  /** Rings what's tracked, through rock too (a spot picked on the map has no pin). */
  setTarget(position: Vec3 | null) {
    if (!position) {
      if (this.#target?.visible) {
        this.#target.visible = false
        this.requestRender()
      }
      return
    }
    if (!this.#target) {
      const ring = new Sprite(new SpriteMaterial({ map: this.#texture('target', ringCanvas), sizeAttenuation: false, depthTest: false, transparent: true }))
      ring.renderOrder = 12
      this.#scaleSprite(ring, this.#targetPx)
      this.#scene.add(ring)
      this.#target = ring
    }
    const at = this.toScene(position)
    at.y += 0.8
    if (this.#target.visible && this.#target.position.distanceToSquared(at) < 0.01) return
    this.#target.position.copy(at)
    this.#target.visible = true
    this.requestRender()
  }

  setPlayers(players: PlayerMarker[]) {
    const seen = new Set<string>()
    let changed = false
    for (const p of players) {
      seen.add(p.id)
      const key = `${p.name}|${p.color}`
      let e = this.#players.get(p.id)
      if (e && e.key !== key) {
        this.#removePlayer(p.id)
        e = undefined
      }
      if (!e) {
        const dot = new Sprite(new SpriteMaterial({ map: this.#texture(`dot:${p.color}`, () => dotCanvas(p.color)), sizeAttenuation: false, depthTest: false, transparent: true }))
        dot.renderOrder = 15
        dot.userData = { kind: 'player', id: p.id }
        this.#scaleSprite(dot, FRIEND_PX)
        const labelCanvas = textCanvas(p.name)
        const label = new Sprite(new SpriteMaterial({ map: new CanvasTexture(labelCanvas), sizeAttenuation: false, depthTest: false, transparent: true }))
        label.renderOrder = 15
        label.center.set(0.5, -0.4)
        label.userData = { kind: 'player', id: p.id, width: labelCanvas.width, height: labelCanvas.height }
        this.#scaleLabel(label)
        this.#scene.add(dot, label)
        e = { dot, label, key }
        this.#players.set(p.id, e)
        changed = true
      }
      const at = this.toScene(p.position)
      at.y += 1
      if (e.dot.position.distanceToSquared(at) < MOVED_SQ) continue
      e.dot.position.copy(at)
      e.label.position.copy(at)
      changed = true
    }
    for (const id of [...this.#players.keys()]) {
      if (seen.has(id)) continue
      this.#removePlayer(id)
      changed = true
    }
    if (changed) this.requestRender()
  }

  #removePlayer(id: string) {
    const e = this.#players.get(id)
    if (!e) return
    this.#scene.remove(e.dot, e.label)
    e.dot.material.dispose()
    e.label.material.map?.dispose()
    e.label.material.dispose()
    this.#players.delete(id)
  }

  /**
   * The route as a tube through its points, colored by how each stretch is travelled
   * (null: none). Past its `walkable` legs (no route found the rest of the way) it's
   * drawn thinner and fainter.
   */
  setRoute(route: TrackPath | null) {
    const points = route?.points ?? []
    const walkable = route?.walkable ?? 0
    // Whole units, as on the 2D map: finer, and every step walked would rebuild the tubes.
    const at = points.map((p) => `${Math.round(p.x)},${Math.round(p.y)},${Math.round(p.z)}`)
    const old = this.#route
    const tubes = new Map<string, Mesh<TubeGeometry, MeshBasicMaterial>>()
    let changed = false
    const tube = (from: number, to: number, radius: number, opacity: number, color = MOVE_COLORS.walk) => {
      const key = `${color}|${radius}|${at.slice(from, to + 1).join('|')}`
      if (tubes.has(key)) return
      const kept = old.get(key)
      if (kept) {
        old.delete(key)
        tubes.set(key, kept)
        return
      }
      const scene = points.slice(from, to + 1).map((p) => {
        const v = this.toScene(p)
        v.y += ROUTE_LIFT
        return v
      })
      const path = new CurvePath<Vector3>()
      for (let i = 1; i < scene.length; i++) if (scene[i].distanceToSquared(scene[i - 1]) > 1e-4) path.add(new LineCurve3(scene[i - 1], scene[i]))
      if (!path.curves.length) return
      const g = new TubeGeometry(path, Math.min(path.curves.length * 2, 2000), radius, 6, false)
      // Drawn over the rock, so a route through a wall or down a level still shows.
      const m = new MeshBasicMaterial({ color, transparent: true, opacity, depthTest: false })
      const mesh = new Mesh(g, m)
      mesh.renderOrder = 5
      this.#scene.add(mesh)
      tubes.set(key, mesh)
      changed = true
    }
    const end = points.length - 1
    const split = Math.min(Math.max(walkable, 0), end)
    if (route) {
      for (const run of moveRuns(route)) {
        // The leg the player is on changes with every step: on its own, so the rest of
        // a long route isn't built again for each.
        const rest = run.from === 0 && run.to > 1 ? 1 : run.from
        if (rest > run.from) tube(run.from, rest, ROUTE_RADIUS, 0.9, MOVE_COLORS[run.move])
        tube(rest, run.to, ROUTE_RADIUS, 0.9, MOVE_COLORS[run.move])
      }
    }
    if (split < end) tube(split, end, ROUTE_RADIUS * 0.5, 0.45)
    for (const gone of old.values()) {
      this.#scene.remove(gone)
      gone.geometry.dispose()
      gone.material.dispose()
      changed = true
    }
    this.#route = tubes
    if (changed) this.requestRender()
  }

  #texture(key: string, draw: () => HTMLCanvasElement): Texture {
    let t = this.#textures.get(key)
    if (!t) {
      t = new CanvasTexture(draw())
      t.colorSpace = SRGBColorSpace
      this.#textures.set(key, t)
    }
    return t
  }

  /** Sprite scale for a size in CSS pixels (sprites without size attenuation). */
  #pxScale(px: number): number {
    const h = this.canvas.clientHeight || 1
    return (2 * px) / (this.#camera.projectionMatrix.elements[5] * h)
  }

  #scaleSprite(s: Sprite, px: number) {
    const k = this.#pxScale(px)
    s.scale.set(k, k, 1)
  }

  #scaleLabel(s: Sprite) {
    const { width, height } = s.userData as { width: number; height: number }
    const k = this.#pxScale(height / LABEL_RATIO)
    s.scale.set((k * width) / height, k, 1)
  }

  #rescaleMarkers() {
    this.#layoutDirty = true
    for (const e of this.#players.values()) {
      this.#scaleSprite(e.dot, FRIEND_PX)
      this.#scaleLabel(e.label)
    }
    if (this.#local) this.#scaleSprite(this.#local.arrow, PLAYER_PX)
    if (this.#target) this.#scaleSprite(this.#target, this.#targetPx)
  }

  // --- picking -----------------------------------------------------------------------

  /** What's under a canvas point (CSS pixels): a marker, else the cave surface. */
  pick(x: number, y: number, markers = true, surface = true): Pick | null {
    const ndc = new Vector2((x / this.canvas.clientWidth) * 2 - 1, -(y / this.canvas.clientHeight) * 2 + 1)
    this.#raycaster.setFromCamera(ndc, this.#camera)
    if (markers) {
      const sprites: Object3D[] = []
      if (this.#local) sprites.push(this.#local.arrow)
      for (const e of this.#players.values()) sprites.push(e.dot)
      for (const e of this.#pins.values()) if (e.sprite.visible) sprites.push(e.sprite)
      // The top badge wins. Raycaster already puts nearer objects first within a layer.
      const hits = this.#raycaster.intersectObjects(sprites, false)
      let hit = hits[0]
      for (const h of hits) if (h.object.renderOrder > hit.object.renderOrder) hit = h
      if (hit) {
        const d = hit.object.userData as { kind: Pick['kind']; id?: string }
        return { kind: d.kind, id: d.id, position: this.toWorld(hit.object.position) }
      }
    }
    if (!surface) return null
    // The cave surface, skipping what's cut away above the clip height.
    const hits = this.#raycaster.intersectObjects([...this.#meshes.values()].map((m) => m.mesh), false)
    const hit = hits.find((h) => !this.#cutAway(h.point))
    if (!hit && this.#models) {
      const at = this.#models.placeAt(x, y)
      this.#renderer.resetState()
      return at && { kind: 'ground', position: this.toWorld(new Vector3(at[0], at[1], -at[2])) }
    }
    return hit ? { kind: 'ground', position: this.toWorld(hit.point) } : null
  }

  /** Name of the pin under a canvas point, for the hover tip. */
  hoverName(x: number, y: number): string | null {
    const p = this.pick(x, y, true, false)
    if (p?.kind !== 'pin' || !p.id) return null
    return (this.#pins.get(p.id)?.sprite.userData.name as string | undefined) ?? null
  }

  // --- drawing -----------------------------------------------------------------------

  requestRender() {
    if (this.#frame || this.#disposed) return
    this.#frame = requestAnimationFrame(() => {
      this.#frame = 0
      this.#draw()
    })
  }

  #draw() {
    // Where the camera looks now, for this frame: not one more after it.
    if (this.#aboveTarget !== null) this.#cutAt(this.#overTarget())
    if (this.#layoutDirty) this.#layoutPins()
    if (this.#local) {
      // The arrow points the player's way on screen: their heading less the camera's.
      const toCamera = this.#camera.position.clone().sub(this.#controls.target)
      const cameraHeading = Math.atan2(-toCamera.x, toCamera.z) // radians, 0 = looking north
      const h = this.#local.heading
      this.#local.arrow.material.rotation = h === null ? 0 : cameraHeading - (h * Math.PI) / 180
    }
    if (this.#models) this.#drawModels(this.#models)
    this.#renderer.render(this.#scene, this.#camera)
  }

  /** Before everything else, which then goes on with their depth. */
  #drawModels(models: ModelsRenderer) {
    const renderer = this.#renderer
    const camera = this.#camera
    camera.updateMatrixWorld()
    renderer.autoClear = false
    renderer.clear()
    // The models have north where the scene has south.
    const { matrix, elements } = this.#modelClip
    elements.set(matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).multiply(NORTH_IS_BACK).elements)
    const gl = renderer.getContext()
    gl.enable(gl.DEPTH_TEST)
    gl.depthFunc(gl.LEQUAL)
    models.draw(elements, this.distance)
    renderer.resetState()
  }

  dispose() {
    this.#disposed = true
    cancelAnimationFrame(this.#frame)
    this.#dropModels()
    this.#controls.dispose()
    for (const id of [...this.#players.keys()]) this.#removePlayer(id)
    this.#scene.traverse((o) => {
      const m = o as Mesh
      m.geometry?.dispose()
      const mat = m.material as { dispose?: () => void } | undefined
      mat?.dispose?.()
    })
    for (const m of this.#pinMaterials.values()) m.dispose()
    for (const t of this.#textures.values()) t.dispose()
    this.#renderer.dispose()
    this.#renderer.forceContextLoss()
    this.canvas.remove()
  }
}

// --- marker images ---------------------------------------------------------------------

const RATIO = 2
const LABEL_RATIO = 2

function arrowCanvas(): HTMLCanvasElement {
  const px = 34 * RATIO
  const c = document.createElement('canvas')
  c.width = c.height = px
  const ctx = c.getContext('2d')!
  ctx.scale(RATIO, RATIO)
  ctx.fillStyle = 'rgba(56,189,248,0.22)'
  ctx.beginPath()
  ctx.arc(17, 17, 15, 0, Math.PI * 2)
  ctx.fill()
  ctx.fillStyle = '#38bdf8'
  ctx.strokeStyle = '#fff'
  ctx.lineWidth = 2
  ctx.lineJoin = 'round'
  ctx.beginPath()
  ctx.moveTo(17, 4)
  ctx.lineTo(26, 27)
  ctx.lineTo(17, 21.5)
  ctx.lineTo(8, 27)
  ctx.closePath()
  ctx.fill()
  ctx.stroke()
  return c
}

function ringCanvas(): HTMLCanvasElement {
  const px = 40 * RATIO
  const c = document.createElement('canvas')
  c.width = c.height = px
  const ctx = c.getContext('2d')!
  ctx.fillStyle = 'rgba(255,224,138,0.18)'
  ctx.strokeStyle = '#ffe08a'
  ctx.lineWidth = 2.5 * RATIO
  ctx.beginPath()
  ctx.arc(px / 2, px / 2, px / 2 - 2 * RATIO, 0, Math.PI * 2)
  ctx.fill()
  ctx.stroke()
  return c
}

function dotCanvas(color: string): HTMLCanvasElement {
  const px = 16 * RATIO
  const c = document.createElement('canvas')
  c.width = c.height = px
  const ctx = c.getContext('2d')!
  ctx.fillStyle = color
  ctx.strokeStyle = '#fff'
  ctx.lineWidth = 2 * RATIO
  ctx.beginPath()
  ctx.arc(px / 2, px / 2, px / 2 - 2 * RATIO, 0, Math.PI * 2)
  ctx.fill()
  ctx.stroke()
  return c
}

function textCanvas(text: string): HTMLCanvasElement {
  const font = `600 ${12 * LABEL_RATIO}px system-ui, sans-serif`
  const probe = document.createElement('canvas').getContext('2d')!
  probe.font = font
  const w = Math.ceil(probe.measureText(text).width) + 12 * LABEL_RATIO
  const h = 20 * LABEL_RATIO
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  const ctx = c.getContext('2d')!
  ctx.fillStyle = 'rgba(10,14,20,0.75)'
  ctx.beginPath()
  ctx.roundRect(0, 0, w, h, 6 * LABEL_RATIO)
  ctx.fill()
  ctx.font = font
  ctx.fillStyle = '#fff'
  ctx.textBaseline = 'middle'
  ctx.fillText(text, 6 * LABEL_RATIO, h / 2)
  return c
}
