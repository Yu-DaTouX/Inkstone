export interface SceneFrame {
  time: number
  width: number
  height: number
  /** 指针相对中心的位置，-1 到 1，已平滑 */
  pointer: { x: number; y: number }
}

export interface Scene {
  resize(width: number, height: number): void
  draw(frame: SceneFrame): void
  dispose(): void
}

export type SceneFactory = (canvas: HTMLCanvasElement) => Scene | null
export type Vec3 = readonly [number, number, number]

export const FULLSCREEN_VERTEX = `#version 300 es
const vec2 corners[3] = vec2[](vec2(-1., -1.), vec2(3., -1.), vec2(-1., 3.));
out vec2 vUv;
void main() {
  vec2 p = corners[gl_VertexID];
  vUv = p * .5 + .5;
  gl_Position = vec4(p, 0., 1.);
}`

export const NOISE_GLSL = `
float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3. - 2. * f);
  return mix(mix(hash(i), hash(i + vec2(1., 0.)), f.x), mix(hash(i + vec2(0., 1.)), hash(i + vec2(1., 1.)), f.x), f.y);
}
float fbm(vec2 p) {
  float sum = 0., amp = .5;
  for (int i = 0; i < 5; i++) { sum += amp * noise(p); p = p * 2.03 + vec2(17.1, 9.2); amp *= .5; }
  return sum;
}`

export interface Program {
  readonly handle: WebGLProgram
  at(name: string): WebGLUniformLocation | null
}

export function linkProgram(gl: WebGL2RenderingContext, vertex: string, fragment: string): Program | null {
  const handle = gl.createProgram()
  for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const) {
    const shader = gl.createShader(type)
    if (!shader) return null
    gl.shaderSource(shader, source)
    gl.compileShader(shader)
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS) && !gl.isContextLost()) console.warn('[recap] shader failed', gl.getShaderInfoLog(shader))
    gl.attachShader(handle, shader)
    gl.deleteShader(shader)
  }
  gl.linkProgram(handle)
  if (!gl.getProgramParameter(handle, gl.LINK_STATUS)) return null
  const known = new Map<string, WebGLUniformLocation | null>()
  return {
    handle,
    at(name) {
      if (!known.has(name)) known.set(name, gl.getUniformLocation(handle, name))
      return known.get(name) ?? null
    }
  }
}

export function openGl(canvas: HTMLCanvasElement, options: WebGLContextAttributes = {}): WebGL2RenderingContext | null {
  return canvas.getContext('webgl2', { alpha: false, antialias: true, powerPreference: 'high-performance', ...options })
}

export function releaseGl(gl: WebGL2RenderingContext): void {
  gl.getExtension('WEBGL_lose_context')?.loseContext()
}

type Uniforms = (gl: WebGL2RenderingContext, program: Program) => void

/** 整屏只有一段片元着色器的场景 */
export function shaderScene(canvas: HTMLCanvasElement, fragment: string, setup?: Uniforms): Scene | null {
  const gl = openGl(canvas, { antialias: false })
  const program = gl && linkProgram(gl, FULLSCREEN_VERTEX, fragment)
  if (!gl || !program) return null
  gl.bindVertexArray(gl.createVertexArray())
  gl.useProgram(program.handle)
  setup?.(gl, program)
  return {
    resize: (width, height) => gl.viewport(0, 0, width, height),
    draw({ time, width, height, pointer }) {
      gl.uniform2f(program.at('uSize'), width, height)
      gl.uniform2f(program.at('uPointer'), pointer.x, pointer.y)
      gl.uniform1f(program.at('uTime'), time)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
    },
    dispose: () => releaseGl(gl)
  }
}

/** 一批点；layout 是每个点的属性名和分量数，data 按它交错排列 */
export function pointBatch(gl: WebGL2RenderingContext, program: Program, layout: ReadonlyArray<readonly [name: string, size: number]>, data: Float32Array): () => void {
  const vao = gl.createVertexArray()
  gl.bindVertexArray(vao)
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer())
  gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW)
  const stride = layout.reduce((sum, [, size]) => sum + size, 0)
  let offset = 0
  for (const [name, size] of layout) {
    const slot = gl.getAttribLocation(program.handle, name)
    if (slot >= 0) {
      gl.enableVertexAttribArray(slot)
      gl.vertexAttribPointer(slot, size, gl.FLOAT, false, stride * 4, offset * 4)
    }
    offset += size
  }
  const count = data.length / stride
  return () => {
    gl.bindVertexArray(vao)
    gl.drawArrays(gl.POINTS, 0, count)
  }
}

const SAMPLE_PX = 220

/** 把文字铺成大致 count 个均匀的点；整段宽 2，中心在原点，y 向上 */
export function textPoints(text: string, font: (size: number) => string, count: number, random: () => number): { points: Array<readonly [x: number, y: number]>; height: number } {
  const sheet = document.createElement('canvas')
  const paint = sheet.getContext('2d', { willReadFrequently: true })
  if (!paint) return { points: [], height: 0 }
  paint.font = font(SAMPLE_PX)
  const measured = paint.measureText(text)
  const width = Math.ceil(measured.width)
  const height = Math.ceil(measured.actualBoundingBoxAscent + measured.actualBoundingBoxDescent)
  sheet.width = width
  sheet.height = height
  paint.font = font(SAMPLE_PX)
  paint.fillText(text, 0, measured.actualBoundingBoxAscent)
  const pixels = paint.getImageData(0, 0, width, height).data
  const inked = (x: number, y: number): boolean => pixels[(Math.floor(y) * width + Math.floor(x)) * 4 + 3] > 128
  let area = 0
  for (let i = 3; i < pixels.length; i += 4) if (pixels[i] > 128) area++
  const step = Math.max(1, Math.sqrt(area / count))
  const points: Array<readonly [number, number]> = []
  for (let row = 0, y = step / 2; y < height; row++, y += step) {
    for (let x = row % 2 ? step / 2 : step; x < width; x += step) {
      if (inked(x, y)) points.push([((x + (random() - 0.5) * step * 0.4) / width) * 2 - 1, (height / 2 - y + (random() - 0.5) * step * 0.4) / width * 2])
    }
  }
  return { points, height: (height / width) * 2 }
}

/** 每次打开都长得一样的随机数 */
export function seeded(seed: number): () => number {
  let state = seed % 2147483647 || 1
  return () => (state = (state * 16807) % 2147483647) / 2147483647
}
