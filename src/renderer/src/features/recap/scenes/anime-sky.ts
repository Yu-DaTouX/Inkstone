import { NOISE_GLSL, shaderScene, type SceneFactory, type Vec3 } from './gl-kit'

// 二次元：赛璐璐天空。云只有亮面、本色、影面三档，边缘是硬的；天色跟着你话最多的那个钟头走。
const FRAGMENT = `#version 300 es
precision highp float;
in vec2 vUv;
uniform vec2 uSize;
uniform vec2 uPointer;
uniform float uTime;
uniform vec3 uTop;
uniform vec3 uMiddle;
uniform vec3 uLow;
uniform vec3 uCloud;
uniform vec3 uShade;
uniform float uNight;
out vec4 color;
${NOISE_GLSL}
// 一团团鼓起来的云：每格放一个大小不等的圆，取离边缘最深的那个
float puffs(vec2 p) {
  vec2 cell = floor(p);
  float best = -1.;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec2 id = cell + vec2(x, y);
    vec2 at = id + .5 + (vec2(hash(id), hash(id + 7.3)) - .5) * .8;
    float r = .42 + hash(id + 3.1) * .5;
    best = max(best, r - length(p - at));
  }
  return best;
}
float mass(vec2 p, float base, float height, float seed) {
  float top = base + height * (fbm(vec2(p.x * 1.1 + seed, seed)) * 1.7 - .45);
  float edge = max(puffs(p * 7. + seed), puffs(p * 15. + seed * 2.) * .55) * .085;
  return top - p.y + edge;
}
void main() {
  vec2 p = vec2(vUv.x * uSize.x / uSize.y, vUv.y);
  vec3 c = mix(uLow, uMiddle, smoothstep(.12, .46, p.y));
  c = mix(c, uTop, smoothstep(.36, 1., p.y));

  vec2 grid = p * 46.;
  vec2 id = floor(grid);
  float spark = hash(id);
  vec2 off = fract(grid) - .5 - (vec2(hash(id + 1.), hash(id + 2.)) - .5) * .7;
  float twinkle = .6 + .4 * sin(uTime * (1. + spark * 3.) + spark * 40.);
  float star = smoothstep(.09 * spark, 0., length(off)) * step(.72, spark) * twinkle;
  float cross = step(.985, spark) * (smoothstep(.02, 0., abs(off.x)) * smoothstep(.4, 0., abs(off.y)) + smoothstep(.02, 0., abs(off.y)) * smoothstep(.4, 0., abs(off.x)));
  float river = pow(max(0., 1. - abs(p.y - .62 - p.x * .22 + (fbm(p * 3.) - .5) * .3) * 3.4), 2.) * fbm(p * 6. + 4.);
  c += (vec3(1., .97, .9) * (star + cross * .9) + vec3(.5, .55, 1.) * river * .55) * uNight * smoothstep(.25, .6, p.y);

  // 一颗拖着双色长尾的彗星
  float aspect = uSize.x / uSize.y;
  vec2 head = vec2(aspect * (.76 - .05 * exp(-uTime * .5)) + uTime * .0012, .79 - uTime * .0008) + uPointer * vec2(-.012, .012);
  vec2 along = normalize(vec2(-1., .52));
  vec2 rel = p - head;
  float s = dot(rel, along), w = dot(rel, vec2(-along.y, along.x)) - s * s * .16;
  float grown = 1.15 * (1. - exp(-uTime * .8));
  float tail = smoothstep(0., .01, s) * smoothstep(grown, 0., s) * exp(-pow(w / (.004 + s * .045), 2.));
  vec3 hue = mix(vec3(.55, .8, 1.), vec3(1., .55, .8), smoothstep(-.02, .03, w - s * .01));
  c += (hue * tail * .9 + vec3(1.) * exp(-dot(rel, rel) * 26000.) * 1.6 + vec3(.6, .8, 1.) * exp(-dot(rel, rel) * 900.) * .45) * mix(.35, 1., uNight);

  for (int i = 0; i < 3; i++) {
    float layer = float(i);
    vec2 q = p + vec2(uTime * (.003 + layer * .003) + uPointer.x * (.01 + layer * .012), uPointer.y * -.008 * layer);
    float base = .34 - layer * .07, tall = .3 - layer * .06, seed = 2.7 + layer * 5.3;
    float depth = mass(q, base, tall, seed);
    float lit = mass(q + vec2(-.012, .022), base, tall, seed);
    float shade = mass(q + vec2(.02, .055), base, tall, seed);
    vec3 cloud = mix(uCloud, uShade, step(0., shade) * .75);
    cloud = mix(cloud, uShade * .8 + uLow * .12, smoothstep(.1, .3, depth));
    cloud = mix(cloud, vec3(1., .96, .92), step(lit, 0.) * .75);
    c = mix(c, mix(cloud, uLow, .34 - layer * .1), smoothstep(-.0015, .0015, depth));
  }
  color = vec4(c, 1.);
}`

interface Palette {
  top: Vec3
  middle: Vec3
  low: Vec3
  cloud: Vec3
  shade: Vec3
  night: number
}

const NIGHT: Palette = { top: [0.03, 0.05, 0.22], middle: [0.16, 0.2, 0.55], low: [0.93, 0.5, 0.62], cloud: [0.55, 0.5, 0.86], shade: [0.2, 0.2, 0.52], night: 1 }
const DAWN: Palette = { top: [0.2, 0.32, 0.72], middle: [0.98, 0.62, 0.62], low: [1, 0.86, 0.56], cloud: [1, 0.8, 0.76], shade: [0.62, 0.46, 0.74], night: 0.35 }
const DAY: Palette = { top: [0.04, 0.36, 0.86], middle: [0.28, 0.66, 0.97], low: [0.74, 0.93, 1], cloud: [0.98, 0.99, 1], shade: [0.6, 0.76, 0.95], night: 0 }
const DUSK: Palette = { top: [0.16, 0.12, 0.44], middle: [0.86, 0.36, 0.5], low: [1, 0.72, 0.36], cloud: [1, 0.62, 0.5], shade: [0.46, 0.24, 0.52], night: 0.5 }

function paletteAt(hour: number): Palette {
  if (hour >= 8 && hour < 17) return DAY
  if (hour >= 17 && hour < 20) return DUSK
  return hour >= 5 && hour < 8 ? DAWN : NIGHT
}

export function animeSkyScene(hour: number): SceneFactory {
  const palette = paletteAt(hour)
  return (canvas) => shaderScene(canvas, FRAGMENT, (gl, program) => {
    for (const [name, value] of [['uTop', palette.top], ['uMiddle', palette.middle], ['uLow', palette.low], ['uCloud', palette.cloud], ['uShade', palette.shade]] as const) gl.uniform3f(program.at(name), ...value)
    gl.uniform1f(program.at('uNight'), palette.night)
  })
}
