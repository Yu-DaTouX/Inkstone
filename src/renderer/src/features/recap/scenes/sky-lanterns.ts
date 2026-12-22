import { FULLSCREEN_VERTEX, linkProgram, NOISE_GLSL, openGl, pointBatch, releaseGl, seeded, textPoints, type SceneFactory } from './gl-kit'

// 新年灯会：天灯从湖边升起，一部分聚成句数，其余继续往上飘；湖面照出倒影。
const LAYOUT = [['aFrom', 2], ['aTo', 2], ['aSize', 1], ['aSeed', 1], ['aDelay', 1]] as const
const WATER = -0.36
const NUMBER_LANTERNS = 1050
const LOOSE_LANTERNS = 900
const CLOSE_LANTERNS = 9

const LANTERN_VERTEX = `#version 300 es
in vec2 aFrom;
in vec2 aTo;
in float aSize;
in float aSeed;
in float aDelay;
uniform float uTime;
uniform float uAspect;
uniform float uHeight;
uniform float uMirror;
uniform vec2 uFit;
uniform vec2 uPointer;
out float vLight;
out float vSeed;
const float WATER = ${WATER};
void main() {
  float t = max(0., uTime - aDelay);
  bool number = aDelay >= 0.;
  vec2 at;
  float light = 1.;
  if (number) {
    float go = clamp(t / 3.2, 0., 1.);
    go = go * go * (3. - 2. * go);
    vec2 from = vec2(aFrom.x * uAspect, WATER + .01);
    vec2 to = vec2(aTo.x * uFit.x, aTo.y * uFit.x + uFit.y);
    at = mix(from, to, vec2(go * go, go));
    at.x += sin(go * 3.14159) * (aSeed - .5) * .5;
    at += vec2(sin(uTime * .7 + aSeed * 40.), cos(uTime * .9 + aSeed * 60.)) * .0035 * go;
    light = smoothstep(0., .35, t);
  } else {
    float climb = fract(aFrom.y + uTime * (.006 + .012 * aSize));
    at = vec2(aFrom.x * uAspect * 1.05 + sin(uTime * .25 + aSeed * 30.) * .03, mix(WATER + .02, 1.25, climb));
    light = smoothstep(0., .06, climb) * mix(.4, .95, min(1., aSize * 8.));
  }
  at.x += uPointer.x * aSize * -.35;
  float size = aSize;
  if (uMirror > 0.) {
    float deep = at.y - WATER;
    at.y = WATER - deep * .72;
    at.x += sin(at.y * 90. - uTime * 1.7 + at.x * 7.) * .012 * (.3 + deep);
    size *= number ? 3. : 2.;
    light *= number ? .11 * exp(-deep * 1.1) : .42 * exp(-deep * .9);
  }
  vLight = light * (.86 + .14 * sin(uTime * (1.5 + aSeed * 2.) + aSeed * 50.));
  vSeed = aSeed;
  gl_Position = vec4(at.x / uAspect, at.y, 0., 1.);
  gl_PointSize = max(2., size * uHeight);
}`

const LANTERN_FRAGMENT = `#version 300 es
precision highp float;
in float vLight;
in float vSeed;
uniform float uMirror;
out vec4 color;
void main() {
  vec2 p = (gl_PointCoord * 2. - 1.) * vec2(1., -1.);
  if (uMirror > 0.) {
    color = vec4(vec3(1., .42, .12) * exp(-p.x * p.x * 26. - p.y * p.y * 3.5) * vLight, 0.);
    return;
  }
  p.x += p.y * (vSeed - .5) * .2;
  float wide = mix(.2, .33, smoothstep(-.42, .2, p.y)) * sqrt(max(0., 1. - pow(max(0., p.y - .12) / .36, 2.)));
  float body = smoothstep(.03, -.03, abs(p.x) - wide) * smoothstep(-.46, -.42, p.y) * step(p.y, .48);
  float flame = exp(-dot(p - vec2(0., -.34), p - vec2(0., -.34)) * 5.5);
  vec3 paper = mix(vec3(.86, .16, .03), vec3(1., .84, .45), clamp(flame * 1.25, 0., 1.));
  paper *= .82 + .18 * smoothstep(.0, .5, abs(sin(p.x / max(wide, .02) * 4.7)));
  float halo = exp(-dot(p, p) * 5.5) * .34;
  color = vec4((paper * body + vec3(1., .36, .08) * halo * (1. - body)) * vLight, body * vLight);
}`

const SHORE = `#version 300 es
precision highp float;
in vec2 vUv;
uniform vec2 uSize;
uniform vec2 uPointer;
uniform float uTime;
out vec4 color;
${NOISE_GLSL}
const float WATER = ${WATER};

float box(vec2 p, vec2 half_) { return step(abs(p.x), half_.x) * step(abs(p.y), half_.y); }

// 一层飞檐：中间高、往外塌、檐角又翘起来
float eave(vec2 p, float wide, float tall) {
  float u = abs(p.x) / wide;
  float top = tall * pow(max(0., 1. - u), 1.7) + tall * .5 * smoothstep(.62, 1., u);
  return step(u, 1.) * step(p.y, top) * step(-tall * .14 + tall * .5 * smoothstep(.62, 1., u), p.y);
}

vec2 tower(vec2 p, float tiers, float wide) {
  float solid = 0., lit = 0.;
  for (float k = 0.; k < tiers; k++) {
    float w = wide * (1. - k * .1), y = k * wide * .82;
    vec2 q = p - vec2(0., y);
    solid = max(solid, box(q - vec2(0., wide * .3), vec2(w * .62, wide * .3)));
    solid = max(solid, eave(q - vec2(0., wide * .56), w, wide * .34));
    float slot = abs(fract(q.x / w * 2.6 + .5) - .5);
    lit = max(lit, box(q - vec2(0., wide * .3), vec2(w * .54, wide * .17)) * step(slot, .34));
  }
  solid = max(solid, box(p - vec2(0., tiers * wide * .82 + wide * .1), vec2(wide * .03, wide * .34)));
  return vec2(solid, lit);
}

vec3 shore(vec2 p) {
  float up = p.y - WATER;
  vec3 c = mix(vec3(.93, .36, .13), vec3(.5, .07, .07), smoothstep(0., .42, up));
  c = mix(c, vec3(.15, .015, .05), smoothstep(.3, 1.35, up));
  float cloud = fbm(vec2(p.x * 1.1 + uTime * .012, up * 3.4 + 4.));
  c += vec3(.55, .12, .05) * smoothstep(.45, .8, cloud) * (1. - smoothstep(.2, 1.3, up)) * .7;
  for (float i = 0.; i < 3.; i++) {
    float x = p.x * (1.1 + i * .5) + i * 7.3 - uPointer.x * (.015 + i * .012);
    float ridge = (.31 - i * .085) * (.45 + fbm(vec2(x, i * 3.)) * 1.1);
    vec3 tone = mix(vec3(.5, .09, .07), vec3(.17, .02, .04), i / 2.);
    tone = mix(tone, vec3(.85, .3, .13), (1. - smoothstep(0., ridge, up)) * (.6 - i * .16));
    c = mix(c, tone, smoothstep(.004, -.004, up - ridge));
  }
  float x = p.x - uPointer.x * .05;
  for (float i = 0.; i < 2.; i++) {
    float cell = (x + i * .13) / .27, id = floor(cell);
    float dice = hash(vec2(id, i + 2.));
    float wide = .07 + dice * .04;
    vec2 q = vec2((fract(cell) - .5) * .27, up);
    vec2 house = tower(q, dice > .74 ? 3. : dice > .3 ? 2. : 1., wide * .8);
    vec3 tone = mix(vec3(.1, .012, .03), vec3(.055, .008, .02), i);
    c = mix(c, tone, house.x);
    c = mix(c, vec3(1., .62, .22) * (.75 + .25 * hash(vec2(id, 9.))), house.y * .9);
  }
  float side = uSize.x / uSize.y;
  vec2 pagoda = tower(vec2(x + side * .8, up), 6., .115);
  c = mix(c, vec3(.045, .006, .018), pagoda.x);
  c = mix(c, vec3(1., .66, .26), pagoda.y);
  c += vec3(1., .4, .12) * exp(-up * 9.) * .2;
  return c;
}

void main() {
  vec2 p = (gl_FragCoord.xy * 2. - uSize) / uSize.y;
  vec3 c;
  if (p.y > WATER) c = shore(p);
  else {
    float deep = WATER - p.y;
    float wave = (noise(vec2(p.x * 5., deep * 60. - uTime * .9)) - .5) + (noise(vec2(p.x * 14., deep * 130. + uTime * 1.3)) - .5) * .6;
    vec2 q = vec2(p.x + wave * .05 * (.2 + deep * 2.), WATER + deep * 1.25 + abs(wave) * .06);
    c = shore(q) * mix(.62, .22, smoothstep(0., .6, deep)) + vec3(.03, .004, .012);
    c += vec3(1., .5, .2) * pow(max(0., wave), 3.) * .5;
  }
  for (float i = 1.; i < 4.; i++) {
    vec2 g = p * (5. + i * 3.) + vec2(sin(uTime * .3 + i) * .5, uTime * (.35 + i * .12));
    vec2 id = floor(g);
    vec2 at = fract(g) - .5 - (vec2(hash(id + i), hash(id + 7. + i)) - .5) * .7;
    c += vec3(1., .74, .38) * step(.72, hash(id + i * 13.)) * smoothstep(.055, .0, length(at)) * (.25 + .5 * abs(sin(uTime * 1.4 + hash(id) * 20.)));
  }
  c *= 1. - .28 * dot(vUv - .5, vUv - .5) * 2.;
  c += (hash(gl_FragCoord.xy) - .5) * .014;
  color = vec4(c, 1.);
}`

function lanterns(text: string, font: (size: number) => string): { data: Float32Array; height: number } {
  const random = seeded(2027)
  const { points, height } = textPoints(text, font, NUMBER_LANTERNS, random)
  const rows: number[][] = Array.from({ length: LOOSE_LANTERNS }, () => [random() * 2 - 1, random(), 0, 0, 0.008 + random() ** 5 * 0.05, random(), -1])
  for (const [x, y] of points) rows.push([(random() * 2 - 1) * 0.9, 0, x, y, 0.029 + random() * 0.006, random(), 0.1 + random() * 1.9])
  for (let i = 0; i < CLOSE_LANTERNS; i++) {
    const side = i % 2 ? 1 : -1
    rows.push([side * (0.66 + random() * 0.32), i / CLOSE_LANTERNS, 0, 0, 0.13 + random() * 0.2, random(), -1])
  }
  return { data: new Float32Array(rows.flat()), height }
}

export function skyLanternScene(text: string, font: (size: number) => string): SceneFactory {
  return (canvas) => {
    const gl = openGl(canvas, { antialias: false })
    const shore = gl && linkProgram(gl, FULLSCREEN_VERTEX, SHORE)
    const lantern = gl && linkProgram(gl, LANTERN_VERTEX, LANTERN_FRAGMENT)
    if (!gl || !shore || !lantern) return null
    const { data, height: tall } = lanterns(text, font)
    const drawLanterns = pointBatch(gl, lantern, LAYOUT, data)
    const blank = gl.createVertexArray()
    gl.enable(gl.BLEND)
    return {
      resize: (width, height) => gl.viewport(0, 0, width, height),
      draw({ time, width, height, pointer }) {
        const aspect = width / height
        gl.blendFunc(gl.ONE, gl.ZERO)
        gl.bindVertexArray(blank)
        gl.useProgram(shore.handle)
        gl.uniform2f(shore.at('uSize'), width, height)
        gl.uniform2f(shore.at('uPointer'), pointer.x, pointer.y)
        gl.uniform1f(shore.at('uTime'), time)
        gl.drawArrays(gl.TRIANGLES, 0, 3)
        gl.useProgram(lantern.handle)
        gl.uniform1f(lantern.at('uTime'), time)
        gl.uniform1f(lantern.at('uAspect'), aspect)
        gl.uniform1f(lantern.at('uHeight'), height)
        gl.uniform2f(lantern.at('uPointer'), pointer.x, pointer.y)
        gl.uniform2f(lantern.at('uFit'), Math.min(aspect * 0.64, 0.92 / tall), 0.34)
        for (const mirror of [1, 0]) {
          gl.blendFunc(gl.ONE, mirror ? gl.ONE : gl.ONE_MINUS_SRC_ALPHA)
          gl.uniform1f(lantern.at('uMirror'), mirror)
          drawLanterns()
        }
      },
      dispose: () => releaseGl(gl)
    }
  }
}
