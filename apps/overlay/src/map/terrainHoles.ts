// Holes in the 3D view's ground.
//
// MapLibre drapes pictures over the whole of its terrain. Where they're see-through it
// still hides what's behind, and it can't leave anything out: a height map joins the end of
// one sheet of ground and the next one far below it with a wall that isn't in the game, and
// its own edge hangs down like a curtain. This leaves out what's see-through, so a map
// pack's ground pictures say where there's ground.
//
// MapLibre has no setting for that, so a line is added to its shader as it's compiled.
// `terrainHoles.test.ts` fails if a new version's shader no longer fits.

/** Where its terrain shader (and no other) takes the colour of the pictures at a spot. */
const DRAPED = 'vec4 surface_color=texture(u_texture,vec2(v_texture_pos.x,1.0-v_texture_pos.y));'

/** A shader's source with the line added, if it's the terrain's. What only tints the
 * ground, like biomes and unexplored parts, doesn't fill a hole. */
export function withHoles(source: string): string {
  return source.replace(DRAPED, `${DRAPED}if (surface_color.a < 0.98) discard;`)
}

/** Has a map leave out the ground where nothing is drawn on it. Right after the map is
 * made, before it compiles its shaders. */
export function cutHoles(gl: WebGL2RenderingContext) {
  const compile = gl.shaderSource.bind(gl)
  gl.shaderSource = (shader, source) => compile(shader, withHoles(source))
}
