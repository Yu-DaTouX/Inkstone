import { prefersReducedMotion, subscribeReducedMotion } from '../../lib/reduced-motion'

// 每颗墨点一组目标值：x、y（CSS 像素）、朱砂程度 0–1、浓淡。位置插值全在顶点着色器里做，主线程只在换形时算一次。
export const INK_STRIDE = 4

const MORPH_S = 1.7
const STAGGER = 0.42
const WASH_SCALE = 0.25
const MAX_DPR = 2
const DROP_LIFE_S = 3

export interface InkPoint {
  x: number
  y: number
}

export interface InkStage {
  readonly count: number
  morph(targets: Float32Array, options?: { spin?: InkPoint; from?: InkPoint }): void
  dispose(): void
}

const POINT_VERTEX = `#version 300 es
in vec4 aFrom;
in vec4 aTo;
in vec2 aSeed;
in float aStir;
uniform vec2 uSize;
uniform vec2 uCenter;
uniform vec2 uPointer;
uniform vec3 uDrop;
uniform float uTime;
uniform float uProgress;
uniform float uSpin;
uniform float uDpr;
out float vTone;
out float vAlpha;

float ease(float x) { return (1. - pow(1. - x, 3.2)) * smoothstep(0., .28, x); }

vec2 flow(vec2 p, vec2 s) {
  float a = uTime + s.x * 2.4;
  return vec2(
    sin(p.y * .0085 + a * .9) + .55 * sin(p.y * .019 - uTime * 1.2 + p.x * .006) + .5 * sin(s.y * 40. + a),
    cos(p.x * .0092 - a * .8) + .55 * cos(p.x * .017 + uTime + p.y * .008) + .5 * cos(s.x * 40. - a)
  );
}

void main() {
  float x = clamp((uProgress - aSeed.x * ${STAGGER}) / ${(1 - STAGGER).toFixed(2)}, 0., 1.);
  float e = ease(x);
  vec4 now = mix(aFrom, aTo, e);
  vec2 p = now.xy;
  vec2 arm = p - uCenter;
  float turn = uSpin / (length(arm) * .004 + .55);
  p = uCenter + mat2(cos(turn), sin(turn), -sin(turn), cos(turn)) * arm;
  float stir = max(sin(3.14159 * e), aStir * (1. - e));
  p += flow(p, aSeed) * (stir * 74. + .9);
  vec2 off = p - uPointer;
  float near = length(off) + .001;
  p += off / near * 30. * exp(-near * near / 5200.);
  vec2 wave = p - uDrop.xy;
  float reach = length(wave) + .001;
  float ring = reach - uDrop.z * 620.;
  p += wave / reach * 42. * exp(-ring * ring / 9000.) * exp(-uDrop.z * 1.5);
  vTone = now.z;
  vAlpha = now.w * (1. - stir * .35);
  gl_Position = vec4(p / uSize * vec2(2., -2.) + vec2(-1., 1.), 0., 1.);
  gl_PointSize = uDpr * (1.15 + aSeed.y * aSeed.y * 1.9) * (.7 + now.w * .5) * (1. + stir * .7);
}`

const POINT_FRAGMENT = `#version 300 es
precision mediump float;
in float vTone;
in float vAlpha;
uniform vec3 uInk;
uniform vec3 uSeal;
out vec4 color;
void main() {
  float d = length(gl_PointCoord - .5) * 2.;
  float a = smoothstep(1., .3, d) * clamp(vAlpha, 0., 1.);
  color = vec4(mix(uInk, uSeal, vTone) * a, a);
}`

const QUAD_VERTEX = `#version 300 es
const vec2 corners[3] = vec2[](vec2(-1., -1.), vec2(3., -1.), vec2(-1., 3.));
out vec2 vUv;
void main() {
  vec2 p = corners[gl_VertexID];
  vUv = p * .5 + .5;
  gl_Position = vec4(p, 0., 1.);
}`

// 底层的水墨晕染：两次扭曲的分形噪声，翻页时从落点晕开一圈
const WASH_FRAGMENT = `#version 300 es
precision highp float;
in vec2 vUv;
uniform vec2 uSize;
uniform vec3 uDrop;
uniform vec3 uInk;
uniform float uTime;
out vec4 color;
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
}
void main() {
  vec2 px = vec2(vUv.x, 1. - vUv.y) * uSize;
  vec2 p = px / 520.;
  float t = uTime * .035;
  vec2 q = vec2(fbm(p + t), fbm(p + vec2(5.2, 1.3) - t));
  float body = fbm(p + 1.9 * q + vec2(t, -t * .6));
  float wash = smoothstep(.42, .86, body) * .11;
  float reach = length(px - uDrop.xy) + (q.x - .5) * 260.;
  float radius = 80. + uDrop.z * 540.;
  float bloom = smoothstep(radius, radius * .35, reach) * exp(-uDrop.z * 1.35) * .3;
  bloom += exp(-pow((reach - radius) / 46., 2.)) * exp(-uDrop.z * 1.7) * .16;
  float a = wash + bloom * (.55 + body);
  color = vec4(uInk * a, a);
}`

const COPY_FRAGMENT = `#version 300 es
precision mediump float;
in vec2 vUv;
uniform sampler2D uImage;
out vec4 color;
void main() { color = texture(uImage, vUv); }`

function ease(x: number): number {
  const s = Math.min(1, x / 0.28)
  return (1 - (1 - x) ** 3.2) * s * s * (3 - 2 * s)
}

function program(gl: WebGL2RenderingContext, vertex: string, fragment: string): WebGLProgram | null {
  const linked = gl.createProgram()
  for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const) {
    const shader = gl.createShader(type)
    if (!shader) return null
    gl.shaderSource(shader, source)
    gl.compileShader(shader)
    gl.attachShader(linked, shader)
    gl.deleteShader(shader)
  }
  gl.linkProgram(linked)
  if (gl.getProgramParameter(linked, gl.LINK_STATUS)) return linked
  if (!gl.isContextLost()) console.warn('[recap] shader failed', gl.getProgramInfoLog(linked))
  return null
}

function tokenColor(token: string): [number, number, number] {
  const probe = document.createElement('canvas')
  probe.width = probe.height = 1
  const paint = probe.getContext('2d')
  const holder = document.createElement('span')
  holder.style.color = `var(${token})`
  document.body.appendChild(holder)
  const value = getComputedStyle(holder).color
  holder.remove()
  if (!paint) return [0.5, 0.5, 0.5]
  paint.fillStyle = value
  paint.fillRect(0, 0, 1, 1)
  const [r, g, b] = paint.getImageData(0, 0, 1, 1).data
  return [r / 255, g / 255, b / 255]
}

export function inkCount(width: number, height: number): number {
  return Math.round(Math.min(46_000, Math.max(20_000, (width * height) / 26)))
}

export function createInkStage(canvas: HTMLCanvasElement, count: number, onLost: () => void): InkStage | null {
  const gl = canvas.getContext('webgl2', { alpha: true, antialias: false, premultipliedAlpha: true })
  if (!gl) return null
  const points = program(gl, POINT_VERTEX, POINT_FRAGMENT)
  const wash = program(gl, QUAD_VERTEX, WASH_FRAGMENT)
  const copy = program(gl, QUAD_VERTEX, COPY_FRAGMENT)
  if (!points || !wash || !copy) return null

  const uniforms = new Map<WebGLProgram, Map<string, WebGLUniformLocation | null>>()
  const at = (owner: WebGLProgram, name: string): WebGLUniformLocation | null => {
    const known = uniforms.get(owner) ?? new Map<string, WebGLUniformLocation | null>()
    uniforms.set(owner, known)
    if (!known.has(name)) known.set(name, gl.getUniformLocation(owner, name))
    return known.get(name) ?? null
  }

  const seeds = new Float32Array(count * 2).map(() => Math.random())
  let from = new Float32Array(count * INK_STRIDE)
  let to = new Float32Array(count * INK_STRIDE)
  const stir = new Float32Array(count)
  const layout = gl.createVertexArray()
  gl.bindVertexArray(layout)
  const buffer = (name: string, size: number, data: Float32Array): WebGLBuffer | null => {
    const created = gl.createBuffer()
    const slot = gl.getAttribLocation(points, name)
    gl.bindBuffer(gl.ARRAY_BUFFER, created)
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW)
    gl.enableVertexAttribArray(slot)
    gl.vertexAttribPointer(slot, size, gl.FLOAT, false, 0, 0)
    return created
  }
  const buffers = { from: buffer('aFrom', INK_STRIDE, from), to: buffer('aTo', INK_STRIDE, to), stir: buffer('aStir', 1, stir), seed: buffer('aSeed', 2, seeds) }
  const upload = (target: WebGLBuffer | null, data: Float32Array): void => {
    gl.bindBuffer(gl.ARRAY_BUFFER, target)
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, data)
  }

  const image = gl.createTexture()
  const frameBuffer = gl.createFramebuffer()
  const empty = gl.createVertexArray()
  let width = 0
  let height = 0
  let washWidth = 0
  let washHeight = 0
  const dpr = Math.min(MAX_DPR, window.devicePixelRatio || 1)
  const resize = (): void => {
    width = canvas.clientWidth
    height = canvas.clientHeight
    canvas.width = Math.max(1, Math.round(width * dpr))
    canvas.height = Math.max(1, Math.round(height * dpr))
    washWidth = Math.max(1, Math.round(width * WASH_SCALE))
    washHeight = Math.max(1, Math.round(height * WASH_SCALE))
    gl.bindTexture(gl.TEXTURE_2D, image)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, washWidth, washHeight, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
    for (const key of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, key, gl.LINEAR)
    for (const key of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, key, gl.CLAMP_TO_EDGE)
    gl.bindFramebuffer(gl.FRAMEBUFFER, frameBuffer)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, image, 0)
  }

  let ink = tokenColor('--fg')
  let seal = tokenColor('--home-print-ink')
  let still = prefersReducedMotion()
  let progress = 1
  let spin = 0
  let spinning = false
  let center: InkPoint = { x: 0, y: 0 }
  let spinSpeed = 0
  let time = Math.random() * 40
  let last = 0
  let frame = 0
  let dropAge = DROP_LIFE_S
  let drop: InkPoint = { x: 0, y: 0 }
  const pointer = { x: -9999, y: -9999, toX: -9999, toY: -9999 }

  const draw = (): void => {
    gl.disable(gl.BLEND)
    gl.bindVertexArray(empty)
    gl.bindFramebuffer(gl.FRAMEBUFFER, frameBuffer)
    gl.viewport(0, 0, washWidth, washHeight)
    gl.useProgram(wash)
    gl.uniform2f(at(wash, 'uSize'), width, height)
    gl.uniform3f(at(wash, 'uDrop'), drop.x, drop.y, dropAge)
    gl.uniform3f(at(wash, 'uInk'), ...ink)
    gl.uniform1f(at(wash, 'uTime'), time)
    gl.drawArrays(gl.TRIANGLES, 0, 3)

    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    gl.viewport(0, 0, canvas.width, canvas.height)
    gl.useProgram(copy)
    gl.bindTexture(gl.TEXTURE_2D, image)
    gl.drawArrays(gl.TRIANGLES, 0, 3)

    gl.enable(gl.BLEND)
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
    gl.bindVertexArray(layout)
    gl.useProgram(points)
    gl.uniform2f(at(points, 'uSize'), width, height)
    gl.uniform2f(at(points, 'uCenter'), center.x, center.y)
    gl.uniform2f(at(points, 'uPointer'), pointer.x, pointer.y)
    gl.uniform3f(at(points, 'uDrop'), drop.x, drop.y, dropAge)
    gl.uniform3f(at(points, 'uInk'), ...ink)
    gl.uniform3f(at(points, 'uSeal'), ...seal)
    gl.uniform1f(at(points, 'uTime'), time)
    gl.uniform1f(at(points, 'uProgress'), progress)
    gl.uniform1f(at(points, 'uSpin'), spin)
    gl.uniform1f(at(points, 'uDpr'), dpr)
    gl.drawArrays(gl.POINTS, 0, count)
  }

  const tick = (now: number): void => {
    frame = 0
    const dt = Math.min(0.05, last ? (now - last) / 1000 : 0.016)
    last = now
    time += dt
    dropAge = Math.min(DROP_LIFE_S, dropAge + dt)
    progress = Math.min(1, progress + dt / MORPH_S)
    spinSpeed += ((spinning ? 1.5 : 0) - spinSpeed) * Math.min(1, dt * 2)
    spin += spinSpeed * dt
    const follow = Math.min(1, dt * 9)
    pointer.x += (pointer.toX - pointer.x) * follow
    pointer.y += (pointer.toY - pointer.y) * follow
    draw()
    schedule()
  }
  const schedule = (): void => {
    if (!frame && !still && !document.hidden) frame = requestAnimationFrame(tick)
  }
  const redraw = (): void => {
    if (still) requestAnimationFrame(draw)
    else schedule()
  }

  const onPointer = (event: PointerEvent): void => {
    const box = canvas.getBoundingClientRect()
    pointer.toX = event.clientX - box.left
    pointer.toY = event.clientY - box.top
    if (pointer.x < -999) Object.assign(pointer, { x: pointer.toX, y: pointer.toY })
  }
  const onLeave = (): void => { pointer.x = pointer.y = pointer.toX = pointer.toY = -9999 }
  const onVisible = (): void => { last = 0; schedule() }
  const onContextLost = (event: Event): void => {
    event.preventDefault()
    onLost()
  }
  const themes = new MutationObserver(() => {
    ink = tokenColor('--fg')
    seal = tokenColor('--home-print-ink')
    redraw()
  })
  const sizes = new ResizeObserver(() => { resize(); redraw() })
  const unsubscribe = subscribeReducedMotion(() => {
    still = prefersReducedMotion()
    if (still) progress = 1
    last = 0
    redraw()
  })
  resize()
  sizes.observe(canvas)
  themes.observe(document.documentElement, { attributes: true })
  window.addEventListener('pointermove', onPointer)
  document.documentElement.addEventListener('pointerleave', onLeave)
  document.addEventListener('visibilitychange', onVisible)
  canvas.addEventListener('webglcontextlost', onContextLost)

  // 把此刻的位置、转角和余下的扰动烘成新的起点，连续快翻也不会跳
  const settle = (): void => {
    const next = new Float32Array(from.length)
    for (let i = 0; i < count; i++) {
      const e = ease(Math.min(1, Math.max(0, (progress - seeds[i * 2] * STAGGER) / (1 - STAGGER))))
      const o = i * INK_STRIDE
      for (let k = 0; k < INK_STRIDE; k++) next[o + k] = from[o + k] + (to[o + k] - from[o + k]) * e
      const dx = next[o] - center.x
      const dy = next[o + 1] - center.y
      const turn = spin / (Math.hypot(dx, dy) * 0.004 + 0.55)
      next[o] = center.x + Math.cos(turn) * dx - Math.sin(turn) * dy
      next[o + 1] = center.y + Math.sin(turn) * dx + Math.cos(turn) * dy
      stir[i] = Math.max(Math.sin(Math.PI * e), stir[i] * (1 - e))
    }
    from = next
    spin = 0
    spinSpeed = 0
  }

  let started = false
  return {
    count,
    morph(targets, options = {}) {
      if (started) settle()
      else {
        // 开场从一滴墨里散出来
        started = true
        for (let i = 0; i < count; i++) {
          const angle = Math.random() * Math.PI * 2
          const reach = Math.sqrt(Math.random()) * Math.min(width, height) * 0.05
          from.set([width / 2 + Math.cos(angle) * reach, height / 2 + Math.sin(angle) * reach, 0, 0.9], i * INK_STRIDE)
        }
      }
      to = Float32Array.from(targets)
      progress = still ? 1 : 0
      spinning = options.spin !== undefined && !still
      if (options.spin) center = options.spin
      if (options.from && !still) {
        drop = options.from
        dropAge = 0
      }
      upload(buffers.from, from)
      upload(buffers.to, to)
      upload(buffers.stir, stir)
      redraw()
    },
    dispose() {
      cancelAnimationFrame(frame)
      still = true
      sizes.disconnect()
      themes.disconnect()
      unsubscribe()
      window.removeEventListener('pointermove', onPointer)
      document.documentElement.removeEventListener('pointerleave', onLeave)
      document.removeEventListener('visibilitychange', onVisible)
      canvas.removeEventListener('webglcontextlost', onContextLost)
      gl.getExtension('WEBGL_lose_context')?.loseContext()
    }
  }
}
