import { logUiError } from '../lib/errors'

export interface Program {
  program: WebGLProgram
  uniforms: Record<string, WebGLUniformLocation | null>
}

/** A program of the 3D views' own shaders. One that fails to build is reported, and draws nothing. */
export function link(gl: WebGL2RenderingContext, vertex: string, fragment: string): Program {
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
  const uniforms: Program['uniforms'] = {}
  for (let i = 0; i < gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS); i++) {
    const { name } = gl.getActiveUniform(program, i)!
    uniforms[name] = gl.getUniformLocation(program, name)
  }
  return { program, uniforms }
}
