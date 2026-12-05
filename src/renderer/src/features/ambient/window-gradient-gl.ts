import { hexToRgb } from './window-gradient'
import type { WindowGradient } from '../../../../shared/appearance'

const TRAIL_MAX = 24
const TRAIL_STEP_PX = 18
const TRAIL_SIGMA = 0.045
const BG_SCALE = 0.5
const DPR_CAP = 1

const VERT = `#version 300 es
layout(location = 0) in vec2 a_pos;
out vec2 v_uv;
void main() {
  v_uv = a_pos * 0.5 + 0.5;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}`

const BG_FRAG = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 outC;
uniform float u_aspect;
uniform float u_time;
uniform float u_brightness;
uniform float u_spread;
uniform vec3 u_base;
uniform vec3 u_a;
uniform vec3 u_b;
uniform vec3 u_floor;
float blob(vec2 uv, vec2 c, float r) {
  vec2 d = uv - c;
  d.y /= u_aspect;
  float q = length(d) / r;
  float s = clamp(1.0 - q * q, 0.0, 1.0);
  return s * s * (3.0 - 2.0 * s);
}
void main() {
  vec2 uv = v_uv;
  float t = u_time;
  float a1 = blob(uv, vec2(0.14 + 0.06 * sin(t * 0.043), 0.30 + 0.06 * cos(t * 0.037)), 0.80 * u_spread);
  float a2 = blob(uv, vec2(0.34 + 0.06 * sin(t * 0.031), 0.86 + 0.05 * cos(t * 0.047)), 0.72 * u_spread);
  float a3 = blob(uv, vec2(0.50 + 0.06 * sin(t * 0.029), 0.52 + 0.06 * cos(t * 0.033)), 0.52 * u_spread);
  float b1 = blob(uv, vec2(0.88 + 0.05 * cos(t * 0.035), 0.36 + 0.06 * sin(t * 0.045)), 0.86 * u_spread);
  float b2 = blob(uv, vec2(0.70 + 0.06 * cos(t * 0.039), 0.90 + 0.05 * sin(t * 0.027)), 0.74 * u_spread);
  float wa = max(max(a1, a2), a3);
  float wb = max(b1, b2);
  vec3 tint = (u_a * (wa * 1.15) + u_b * (wb * 1.20)) / max(wa + wb, 1e-4);
  vec3 col = mix(u_base, tint, clamp(wa + wb, 0.0, 1.0) * 0.96);
  float l = dot(col, vec3(0.2126, 0.7152, 0.0722));
  col = mix(vec3(l), col, 1.2) * u_brightness;
  col = clamp(max(col, u_floor), 0.0, 1.0);
  outC = vec4(col, 1.0);
}`

const SHOW_FRAG = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 outC;
uniform sampler2D u_bg;
uniform vec4 u_p0[${TRAIL_MAX}];
uniform vec2 u_p1[${TRAIL_MAX}];
uniform int u_count;
uniform float u_aspect;
uniform float u_sigma;
uniform float u_life;
uniform float u_strength;
void main() {
  vec2 uv = v_uv;
  vec2 dirSum = vec2(0.0);
  float ink = 0.0;
  float s3 = 3.0 * u_sigma;
  float ss = u_sigma * u_sigma;
  for (int i = 0; i < ${TRAIL_MAX}; i++) {
    if (i >= u_count) break;
    vec4 p = u_p0[i];
    if (p.z > u_life) continue;
    float dist = length((uv - p.xy) * vec2(u_aspect, 1.0));
    if (dist > s3) continue;
    float g = exp(-(dist * dist) / (2.0 * ss)) * 0.70 + exp(-(dist * dist) / (8.0 * ss)) * 0.30;
    g *= 1.0 - smoothstep(2.2 * u_sigma, s3, dist);
    float env = g * p.w * exp(-p.z / (u_life * 0.45));
    dirSum += vec2(u_p1[i].x / u_aspect, u_p1[i].y) * env;
    ink += env;
  }
  float inkC = clamp(ink, 0.0, 1.0);
  vec2 dirN = length(dirSum) > 1e-5 ? normalize(dirSum) : vec2(0.0);
  vec3 c0 = texture(u_bg, uv).rgb;
  vec3 behind = texture(u_bg, clamp(uv - dirN * (u_sigma * 2.8) * inkC, vec2(0.0), vec2(1.0))).rgb;
  vec3 col = c0 + clamp(mix(c0, behind, min(inkC, 0.95)) - c0, vec3(-0.032 * u_strength), vec3(0.032 * u_strength));
  float l0 = dot(c0, vec3(0.2126, 0.7152, 0.0722));
  float lc = dot(col, vec3(0.2126, 0.7152, 0.0722));
  col *= clamp(l0 * (1.0 + 0.012 * u_strength * inkC) / max(lc, 1e-4), 0.60, 1.60);
  float n = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453);
  col += (n - 0.5) / 255.0;
  outC = vec4(clamp(col, 0.0, 1.0), 1.0);
}`

interface TrailPoint { x: number; y: number; t0: number; w: number; dx: number; dy: number }

export interface GradientRenderer {
  resize(): void
  setParams(params: WindowGradient): void
  pointer(clientX: number, clientY: number): void
  draw(nowSec: number): void
  trailAlive(nowSec: number): boolean
  dispose(): void
}

function compile(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader {
  const shader = gl.createShader(type)
  if (!shader) throw new Error('shader')
  gl.shaderSource(shader, src)
  gl.compileShader(shader)
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader) ?? 'shader')
  return shader
}

function link(gl: WebGL2RenderingContext, frag: string): WebGLProgram {
  const program = gl.createProgram()
  if (!program) throw new Error('program')
  const vs = compile(gl, gl.VERTEX_SHADER, VERT)
  const fs = compile(gl, gl.FRAGMENT_SHADER, frag)
  gl.attachShader(program, vs)
  gl.attachShader(program, fs)
  gl.linkProgram(program)
  gl.deleteShader(vs)
  gl.deleteShader(fs)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) ?? 'link')
  return program
}

function uniforms<K extends string>(gl: WebGL2RenderingContext, program: WebGLProgram, names: readonly K[]): Record<K, WebGLUniformLocation | null> {
  return Object.fromEntries(names.map((name) => [name, gl.getUniformLocation(program, `u_${name}`)])) as Record<K, WebGLUniformLocation | null>
}

export function createGradientRenderer(canvas: HTMLCanvasElement): GradientRenderer | null {
  const gl = canvas.getContext('webgl2', { antialias: false, depth: false, stencil: false, alpha: false, preserveDrawingBuffer: false, powerPreference: 'low-power' })
  if (!gl) return null
  const bgProgram = link(gl, BG_FRAG)
  const showProgram = link(gl, SHOW_FRAG)
  const bgU = uniforms(gl, bgProgram, ['aspect', 'time', 'brightness', 'spread', 'base', 'a', 'b', 'floor'] as const)
  const showU = uniforms(gl, showProgram, ['bg', 'p0', 'p1', 'count', 'aspect', 'sigma', 'life', 'strength'] as const)

  const quad = gl.createBuffer()
  const vao = gl.createVertexArray()
  gl.bindVertexArray(vao)
  gl.bindBuffer(gl.ARRAY_BUFFER, quad)
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW)
  gl.enableVertexAttribArray(0)
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0)
  gl.bindVertexArray(null)

  let width = 2
  let height = 2
  let aspect = 1
  let bgW = 2
  let bgH = 2
  let bgTex: WebGLTexture | null = null
  let bgFbo: WebGLFramebuffer | null = null
  let a: [number, number, number] = [0, 0, 0]
  let b: [number, number, number] = [0, 0, 0]
  let base: [number, number, number] = [0, 0, 0]
  let floor: [number, number, number] = [0, 0, 0]
  let spread = 1
  let brightness = 1
  let trailOn = true
  let sigma = TRAIL_SIGMA
  let strength = 1
  let life = 0.85

  const trail: TrailPoint[] = []
  let last: { x: number; y: number } | null = null
  let carry = 0
  let prev: { x: number; y: number; at: number } | null = null
  let speed = 0
  const p0 = new Float32Array(TRAIL_MAX * 4)
  const p1 = new Float32Array(TRAIL_MAX * 2)

  const allocBg = (): void => {
    if (bgTex) gl.deleteTexture(bgTex)
    if (bgFbo) gl.deleteFramebuffer(bgFbo)
    bgW = Math.max(2, Math.round(width * BG_SCALE))
    bgH = Math.max(2, Math.round(height * BG_SCALE))
    bgTex = gl.createTexture()
    gl.bindTexture(gl.TEXTURE_2D, bgTex)
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, bgW, bgH)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    bgFbo = gl.createFramebuffer()
    gl.bindFramebuffer(gl.FRAMEBUFFER, bgFbo)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, bgTex, 0)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
  }

  const push = (u: number, v: number, dx: number, dy: number, now: number): void => {
    trail.push({ x: u, y: v, t0: now, w: Math.min(0.3 + speed / 900, 1) * strength, dx, dy })
    if (trail.length > TRAIL_MAX) trail.shift()
  }

  return {
    resize() {
      const cssW = Math.max(1, canvas.clientWidth || window.innerWidth)
      const cssH = Math.max(1, canvas.clientHeight || window.innerHeight)
      const dpr = Math.min(window.devicePixelRatio || 1, DPR_CAP)
      width = Math.max(2, Math.round(cssW * dpr))
      height = Math.max(2, Math.round(cssH * dpr))
      if (canvas.width !== width) canvas.width = width
      if (canvas.height !== height) canvas.height = height
      aspect = cssW / cssH
      allocBg()
    },
    setParams(params) {
      a = hexToRgb(params.from)
      b = hexToRgb(params.to)
      base = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2]
      floor = [base[0] * params.floor, base[1] * params.floor, base[2] * params.floor]
      sigma = TRAIL_SIGMA * params.trailSize
      strength = params.trailStrength
      life = params.trailLife
      spread = params.spread
      brightness = params.brightness
      trailOn = params.trail
      if (!trailOn) trail.length = 0
    },
    pointer(clientX, clientY) {
      if (!trailOn) return
      const rect = canvas.getBoundingClientRect()
      if (!rect.width || !rect.height) return
      const x = clientX - rect.left
      const y = clientY - rect.top
      const nowMs = performance.now()
      if (prev) speed = speed * 0.65 + (Math.hypot(x - prev.x, y - prev.y) / Math.max((nowMs - prev.at) / 1000, 1e-3)) * 0.35
      prev = { x, y, at: nowMs }
      if (!last) {
        last = { x, y }
        carry = 0
        return
      }
      const dx = x - last.x
      const dy = y - last.y
      const seg = Math.hypot(dx, dy)
      if (seg < 0.01) return
      const now = nowMs / 1000
      const nx = dx / seg
      const ny = -dy / seg
      let travelled = 0
      let need = TRAIL_STEP_PX - carry
      while (travelled + need <= seg) {
        travelled += need
        const t = travelled / seg
        push((last.x + dx * t) / rect.width, 1 - (last.y + dy * t) / rect.height, nx, ny, now)
        need = TRAIL_STEP_PX
      }
      carry = seg - travelled
      if (carry > 1.5) {
        push(x / rect.width, 1 - y / rect.height, nx, ny, now)
        carry = 0
      }
      last = { x, y }
    },
    trailAlive(nowSec) {
      while (trail.length && nowSec - trail[0].t0 > life) trail.shift()
      return trail.length > 0
    },
    draw(nowSec) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, bgFbo)
      gl.viewport(0, 0, bgW, bgH)
      gl.useProgram(bgProgram)
      gl.uniform1f(bgU.aspect, aspect)
      gl.uniform1f(bgU.time, nowSec)
      gl.uniform1f(bgU.brightness, brightness)
      gl.uniform1f(bgU.spread, spread)
      gl.uniform3fv(bgU.base, base)
      gl.uniform3fv(bgU.a, a)
      gl.uniform3fv(bgU.b, b)
      gl.uniform3fv(bgU.floor, floor)
      gl.bindVertexArray(vao)
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)

      gl.bindFramebuffer(gl.FRAMEBUFFER, null)
      gl.viewport(0, 0, width, height)
      gl.useProgram(showProgram)
      gl.activeTexture(gl.TEXTURE0)
      gl.bindTexture(gl.TEXTURE_2D, bgTex)
      gl.uniform1i(showU.bg, 0)
      const n = Math.min(trail.length, TRAIL_MAX)
      for (let i = 0; i < n; i++) {
        const p = trail[i]
        p0.set([p.x, p.y, nowSec - p.t0, p.w], i * 4)
        p1.set([p.dx, p.dy], i * 2)
      }
      if (n > 0) {
        gl.uniform4fv(showU.p0, p0)
        gl.uniform2fv(showU.p1, p1)
      }
      gl.uniform1i(showU.count, n)
      gl.uniform1f(showU.aspect, aspect)
      gl.uniform1f(showU.sigma, sigma)
      gl.uniform1f(showU.life, life)
      gl.uniform1f(showU.strength, strength)
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
      gl.bindVertexArray(null)
    },
    dispose() {
      if (bgTex) gl.deleteTexture(bgTex)
      if (bgFbo) gl.deleteFramebuffer(bgFbo)
      gl.deleteBuffer(quad)
      gl.deleteVertexArray(vao)
      gl.deleteProgram(bgProgram)
      gl.deleteProgram(showProgram)
      // 显式通知驱动释放 WebGL 上下文与画布缓冲，避免隐藏或卸载后长期占用 GPU 进程显存
      gl.getExtension('WEBGL_lose_context')?.loseContext()
      canvas.width = 0
      canvas.height = 0
    }
  }
}
