import { FULLSCREEN_VERTEX, linkProgram, NOISE_GLSL, openGl, pointBatch, releaseGl, seeded, textPoints, type SceneFactory } from './gl-kit'

// 新年烟花：先炸出来年的数字，四周轮番绽放，水面和烟尘跟着被照亮。
const LAYOUT = [['aDir', 3], ['aLag', 1], ['aSeed', 1]] as const
const WATER = -0.56
const SHELLS = 9
const SPARKS = 420
const TRAIL = 9
const YEAR_SPARKS = 1500
const YEAR_TRAIL = 3
const RISE_S = 0.9
const YEAR_EVERY_S = 9
const TINTS = [[1, 0.36, 0.2], [1, 0.76, 0.32], [0.36, 0.7, 1], [0.95, 0.4, 0.85], [0.45, 1, 0.68], [1, 0.9, 0.7]] as const

const SPARK_VERTEX = `#version 300 es
in vec3 aDir;
in float aLag;
in float aSeed;
uniform float uAspect;
uniform float uHeight;
uniform float uMirror;
uniform float uAge;
uniform float uYear;
uniform float uKind;
uniform vec2 uAt;
uniform vec2 uFit;
uniform vec3 uTint;
out vec3 vColor;
void main() {
  float age = uAge - aLag * (uYear > 0. ? .05 : .032);
  float t = age - ${RISE_S};
  vec2 at;
  float light;
  float size = .012;
  vec3 tint = uTint;
  if (t < 0.) {
    float go = clamp(age / ${RISE_S}, 0., 1.);
    at = vec2(uAt.x + sin(go * 14. + uAt.y * 9.) * .004, mix(${WATER}, uAt.y, 1. - pow(1. - go, 2.2)));
    light = .16 * step(0., age) * step(aSeed, .03) * (1. - go * .6) * (1. - aLag / ${TRAIL}.);
    tint = vec3(1., .8, .5);
  } else if (uYear > 0.) {
    float go = 1. - exp(-t * 3.4);
    float fall = max(0., t - 4.6 - aSeed * .8);
    at = uAt + aDir.xy * uFit.x * go;
    at.y -= fall * fall * .16;
    at += vec2(sin(t * 3. + aSeed * 50.), cos(t * 2.6 + aSeed * 70.)) * .0022;
    light = min(1., .05 + t * 2.) * (1.5 * exp(-t * 2.) + .72 + .38 * sin(t * 11. + aSeed * 90.)) * exp(-fall * 1.5) * (1. - aLag / ${YEAR_TRAIL}.);
    tint = mix(vec3(1., .72, .3), vec3(1., .95, .82), aSeed);
    size = .0125;
  } else {
    bool willow = uKind > .66;
    vec3 dir = aDir;
    if (uKind < .22) dir = vec3(normalize(aDir.xy + 1e-4) * vec2(1., .42) * .95, 0.) + aDir * .04;
    float drag = willow ? 1.5 : 2.5;
    float reach = (willow ? .52 : .44) * (.75 + fract(uAt.x * 7.3) * .5);
    at = uAt + dir.xy * reach * (1. - exp(-t * drag)) * (1. + dir.z * .12);
    at.y -= (willow ? .11 : .07) * t * t;
    float fade = willow ? .85 : 1.35;
    light = (.025 + smoothstep(0., .55, t)) * exp(-t * fade) * (uKind < .22 ? 1.1 : 1.9) * pow(1. - aLag / ${TRAIL}., 1.4);
    if (t > 1.) light *= .35 + .9 * step(.45, fract(aSeed * 31. + t * 7.));
    if (willow) tint = vec3(1., .7, .32);
    else if (uKind > .44) tint = mix(uTint, uTint.brg, step(.62, length(aDir)));
    tint = mix(vec3(1., .96, .9), tint, smoothstep(0., .2, t));
  }
  if (uMirror > 0.) {
    float deep = at.y - ${WATER};
    at.y = ${WATER} - deep * .6;
    at.x += sin(at.y * 120. + uAge * 3. + at.x * 20.) * .012;
    light *= .26;
    size *= 1.8;
  }
  vColor = tint * max(0., light);
  gl_Position = light < .012 ? vec4(2., 2., 0., 1.) : vec4(at.x / uAspect, at.y, 0., 1.);
  gl_PointSize = max(2., size * uHeight * (1. - aLag * .06));
}`

const SPARK_FRAGMENT = `#version 300 es
precision highp float;
in vec3 vColor;
out vec4 color;
void main() {
  vec2 p = gl_PointCoord * 2. - 1.;
  float d = dot(p, p);
  color = vec4(vColor * (exp(-d * 14.) + exp(-d * 3.6) * .22) * smoothstep(1., .6, d), 1.);
}`

const NIGHT = `#version 300 es
precision highp float;
in vec2 vUv;
uniform vec2 uSize;
uniform float uTime;
uniform vec4 uFlash[${SHELLS + 1}];
uniform vec3 uTints[${SHELLS + 1}];
out vec4 color;
${NOISE_GLSL}
const float WATER = ${WATER};

vec3 night(vec2 p) {
  float up = p.y - WATER;
  vec3 c = mix(vec3(.07, .06, .16), vec3(.008, .01, .035), smoothstep(0., 1.2, up));
  c += vec3(.5, .2, .16) * exp(-up * 7.) * .3;
  float smoke = fbm(p * 1.7 + vec2(uTime * .03, 0.));
  for (int i = 0; i < ${SHELLS + 1}; i++) {
    vec2 off = p - uFlash[i].xy;
    c += uTints[i] * uFlash[i].z * exp(-dot(off, off) * 3.2) * (.06 + smoke * .34);
  }
  vec2 g = p * 42.;
  c += step(.986, hash(floor(g))) * smoothstep(.3, 0., length(fract(g) - .5)) * smoothstep(.3, .9, up) * .5;
  for (float i = 0.; i < 2.; i++) {
    float cell = p.x * (9. + i * 5.) + i * 3.7, id = floor(cell);
    float dice = hash(vec2(id, i));
    float tall = (.05 + dice * dice * .3) * (1. - i * .35) * (.55 + .45 * noise(vec2(p.x * 1.4 + i, 3.)));
    if (up < tall && fract(cell) > .06) {
      c = mix(vec3(.028, .03, .075), vec3(.012, .012, .035), i);
      vec2 w = vec2(fract(cell) * 6., up * 95.);
      float lit = step(.6, hash(floor(w) + id * 17.)) * step(.25, fract(w.x)) * step(.35, fract(w.y));
      c += mix(vec3(1., .72, .36), vec3(.5, .75, 1.), step(.8, hash(vec2(id, 5.)))) * lit * (.26 + i * .16);
    }
  }
  return c;
}

void main() {
  vec2 p = (gl_FragCoord.xy * 2. - uSize) / uSize.y;
  vec3 c;
  if (p.y > WATER) c = night(p);
  else {
    float deep = WATER - p.y;
    float wave = noise(vec2(p.x * 7., deep * 80. - uTime)) - .5;
    c = night(vec2(p.x + wave * .05, WATER + deep * 1.4 + abs(wave) * .05)) * .5;
  }
  c += (hash(gl_FragCoord.xy + fract(uTime) * 31.) - .5) * .014;
  color = vec4(c, 1.);
}`

function sparks(): Float32Array {
  const random = seeded(88)
  const rows: number[] = []
  for (let i = 0; i < SPARKS; i++) {
    const z = random() * 2 - 1
    const turn = random() * Math.PI * 2
    const flat = Math.sqrt(1 - z * z)
    const speed = 0.62 + 0.38 * Math.sqrt(random())
    const seed = random()
    for (let lag = 0; lag < TRAIL; lag++) rows.push(Math.cos(turn) * flat * speed, Math.sin(turn) * flat * speed, z * speed, lag, seed)
  }
  return new Float32Array(rows)
}

const dice = (slot: number, round: number, salt: number): number => {
  const value = Math.sin(slot * 127.1 + round * 311.7 + salt * 74.7) * 43758.5453
  return value - Math.floor(value)
}

export function fireworksScene(text: string, font: (size: number) => string): SceneFactory {
  return (canvas) => {
    const gl = openGl(canvas, { antialias: false })
    const night = gl && linkProgram(gl, FULLSCREEN_VERTEX, NIGHT)
    const spark = gl && linkProgram(gl, SPARK_VERTEX, SPARK_FRAGMENT)
    if (!gl || !night || !spark) return null
    const drawShell = pointBatch(gl, spark, LAYOUT, sparks())
    const random = seeded(2027)
    const { points, height: tall } = textPoints(text, font, YEAR_SPARKS, random)
    const drawYear = pointBatch(gl, spark, LAYOUT, new Float32Array(points.flatMap(([x, y]) => {
      const seed = random()
      return Array.from({ length: YEAR_TRAIL }, (_, lag) => [x, y, 0, lag, seed]).flat()
    })))
    const blank = gl.createVertexArray()
    const flashes = new Float32Array((SHELLS + 1) * 4)
    const tints = new Float32Array((SHELLS + 1) * 3)
    gl.enable(gl.BLEND)
    return {
      resize: (width, height) => gl.viewport(0, 0, width, height),
      draw({ time, width, height }) {
        const aspect = width / height
        const shells = Array.from({ length: SHELLS }, (_, slot) => {
          const every = 4.2 + dice(slot, 0, 1) * 2.2
          const clock = time + dice(slot, 0, 2) * every
          const round = Math.floor(clock / every)
          const edge = dice(slot, round, 3) * 2 - 1
          return {
            age: clock - round * every,
            x: Math.sign(edge) * (0.5 + Math.abs(edge) * 0.42) * aspect,
            y: 0.16 + dice(slot, round, 4) * 0.62,
            kind: dice(slot, round, 5),
            tint: TINTS[Math.floor(dice(slot, round, 6) * TINTS.length)]
          }
        })
        const year = { age: (time - 0.4) % YEAR_EVERY_S, x: 0, y: 0.42, kind: 0, tint: TINTS[1] }
        ;[...shells, year].forEach(({ age, x, y, tint }, i) => {
          const since = age - RISE_S
          flashes.set([x, y, since > 0 ? Math.exp(-since * 2.4) * 1.1 : 0, 0], i * 4)
          tints.set(tint, i * 3)
        })
        gl.blendFunc(gl.ONE, gl.ZERO)
        gl.bindVertexArray(blank)
        gl.useProgram(night.handle)
        gl.uniform2f(night.at('uSize'), width, height)
        gl.uniform1f(night.at('uTime'), time)
        gl.uniform4fv(night.at('uFlash'), flashes)
        gl.uniform3fv(night.at('uTints'), tints)
        gl.drawArrays(gl.TRIANGLES, 0, 3)
        gl.blendFunc(gl.ONE, gl.ONE)
        gl.useProgram(spark.handle)
        gl.uniform1f(spark.at('uAspect'), aspect)
        gl.uniform1f(spark.at('uHeight'), height)
        gl.uniform2f(spark.at('uFit'), Math.min(aspect * 0.5, 0.6 / tall), 0)
        for (const mirror of [1, 0]) {
          gl.uniform1f(spark.at('uMirror'), mirror)
          for (const shell of [...shells, year]) {
            gl.uniform1f(spark.at('uYear'), shell === year ? 1 : 0)
            gl.uniform1f(spark.at('uAge'), shell.age)
            gl.uniform1f(spark.at('uKind'), shell.kind)
            gl.uniform2f(spark.at('uAt'), shell.x, shell.y)
            gl.uniform3fv(spark.at('uTint'), shell.tint)
            ;(shell === year ? drawYear : drawShell)()
          }
        }
      },
      dispose: () => releaseGl(gl)
    }
  }
}
