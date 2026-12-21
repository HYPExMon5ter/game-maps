// What the 3D view changes in MapLibre's ground: holes in it, and shorter strips at its seams.
//
// MapLibre drapes pictures over the whole of its terrain. Where they're see-through it
// still hides what's behind, and it can't leave anything out: a height map joins the end of
// one sheet of ground and the next one far below it with a wall that isn't in the game, and
// its own edge hangs down like a curtain. This leaves out what's see-through, so a map
// pack's ground pictures say where there's ground.
//
// Where a near tile meets a far one, of fewer heights, there are cracks a pixel wide. MapLibre
// closes them with a strip hanging from each tile's edges, a fifth of the tile long: where the
// ground ends at such an edge that's a wall under it. A fraction of it closes them as well.
//
// MapLibre has no settings for these, so its shaders are changed as they're compiled.
// `terrainShaders.test.ts` fails if a new version's no longer fit.

/** Where its terrain shader (and no other) takes the colour of the pictures at a spot. */
const DRAPED = 'vec4 surface_color=texture(u_texture,vec2(v_texture_pos.x,1.0-v_texture_pos.y));'

/** Where its terrain shaders say how far down a strip's lower edge is. */
const SKIRT = 'float ele_delta=a_pos3d.z==1.0 ? u_ele_delta : 0.0;'

/** How much of MapLibre's strips is left: a fiftieth of a tile. Under a hundredth left cracks on
 * mountainsides, where the far tile's heights are furthest off. */
const SKIRT_SHARE = '0.1'

/** A shader's source with the line added, if it's the terrain's. What only tints the
 * ground, like biomes and unexplored parts, doesn't fill a hole. */
export function withHoles(source: string): string {
  return source.replace(DRAPED, `${DRAPED}if (surface_color.a < 0.98) discard;`)
}

/** A shader's source with short strips, if it draws the terrain's. */
export function withShortSkirts(source: string): string {
  return source.replace(SKIRT, SKIRT.replace('u_ele_delta', `${SKIRT_SHARE}*u_ele_delta`))
}

/** Has a map leave out the ground where nothing is drawn on it, and close its seams with no
 * more than it takes. Right after the map is made, before it compiles its shaders. */
export function adaptTerrain(gl: WebGL2RenderingContext) {
  const compile = gl.shaderSource.bind(gl)
  gl.shaderSource = (shader, source) => compile(shader, withShortSkirts(withHoles(source)))
}
