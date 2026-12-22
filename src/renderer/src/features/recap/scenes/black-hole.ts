import { NOISE_GLSL, shaderScene, type SceneFactory } from './gl-kit'

// 科幻：吸积盘绕一圈就是这一年，一天一段弧，越忙越亮、伸得越远；最忙那天喷出光柱。
// 长度以史瓦西半径为 1，逐步积分光线，弯折和光子环都是算出来的。
const FRAGMENT = `#version 300 es
precision highp float;
uniform vec2 uSize;
uniform vec2 uPointer;
uniform float uTime;
uniform sampler2D uDays;
uniform float uCount;
uniform float uPeak;
out vec4 color;
${NOISE_GLSL}
const float INNER = 2.7;
const float TAU = 6.28318;
const int STEPS = 150;

float hash3(vec3 p) { p = fract(p * vec3(.1031, .11369, .13787)); p += dot(p, p.yzx + 19.19); return fract((p.x + p.y) * p.z); }
float noise3(vec3 p) {
  vec3 i = floor(p), f = fract(p);
  f = f * f * (3. - 2. * f);
  vec2 e = vec2(0., 1.);
  return mix(
    mix(mix(hash3(i), hash3(i + e.yxx), f.x), mix(hash3(i + e.xyx), hash3(i + e.yyx), f.x), f.y),
    mix(mix(hash3(i + e.xxy), hash3(i + e.yxy), f.x), mix(hash3(i + e.xyy), hash3(i + e.yyy), f.x), f.y), f.z);
}

vec3 heavens(vec3 d) {
  float cloud = 0., amp = .5;
  vec3 q = d * 2.6 + 3.;
  for (int i = 0; i < 4; i++) { cloud += amp * noise3(q); q *= 2.1; amp *= .5; }
  float band = exp(-pow(dot(d, normalize(vec3(.35, .8, -.3))) * 3.2, 2.));
  vec3 c = mix(vec3(.012, .018, .05), vec3(.16, .1, .16), band * cloud) * (.35 + cloud);
  c += vec3(.3, .17, .1) * band * pow(cloud, 3.) * 1.4;
  for (float k = 0.; k < 3.; k++) {
    vec3 g = d * (46. + k * 42.), id = floor(g);
    float dice = hash3(id + k * 31.);
    vec3 at = fract(g) - .5 - (vec3(hash3(id + 1.), hash3(id + 2.), hash3(id + 3.)) - .5) * .5;
    float star = step(.955 - band * .05, dice) * exp(-dot(at, at) * 130.) * (.4 + 2.2 * pow(hash3(id + 4.), 6.));
    c += star * mix(vec3(.65, .78, 1.), vec3(1., .82, .62), hash3(id + 5.));
  }
  return c;
}

float spin() { return uTime * .05; }

vec4 disk(vec3 q, vec3 ray) {
  float r = length(q.xz);
  if (r < INNER * .94 || r > 13.) return vec4(0.);
  float turn = fract((atan(q.z, q.x) - spin()) / TAU);
  float busy = texture(uDays, vec2(turn, .5)).r;
  float apart = abs(fract(turn - (uPeak + .5) / uCount + .5) - .5) * TAU * r;
  float today = exp(-apart * apart * 5.);
  float reach = 6.4 + busy * 5.2;
  float body = smoothstep(INNER * .94, INNER * 1.25, r) * pow(1. - smoothstep(INNER * 1.1, reach, r), 1.25);
  vec2 flat_ = q.xz * mat2(cos(spin()), sin(spin()), -sin(spin()), cos(spin()));
  float rings = noise(vec2(r * 11. + noise(flat_ * .8) * 3., 2.)) * .6 + noise(vec2(r * 31., 7.)) * .4;
  float dust = fbm(flat_ * 1.7 + 9.);
  float bright = body * (.12 + rings * 1.35) * (.3 + dust * 1.35) * mix(.35, 1.55, mix(.6, busy, smoothstep(2.9, 4.6, r)));
  float heat = clamp((r - INNER) / 7.5, 0., 1.);
  vec3 c = mix(vec3(1.2, .86, .56), vec3(1.15, .46, .13), smoothstep(0., .3, heat));
  c = mix(c, vec3(.62, .13, .035), smoothstep(.3, 1., heat)) * mix(1.35, .95, smoothstep(0., .8, heat));
  c = mix(c, vec3(.6, .82, 1.3) * 2., today * smoothstep(3., 4.4, r) * .85);
  vec3 flow = normalize(vec3(-q.z, 0., q.x)) * sqrt(.5 / r);
  float boost = 1. / (1. + dot(flow, ray));
  c *= pow(boost, 3.2);
  return vec4(c * bright, clamp(bright * 1.7, 0., .96));
}

void main() {
  vec2 p = (gl_FragCoord.xy * 2. - uSize) / uSize.y;
  p.x -= min(.16, uSize.x / uSize.y * .1);
  float roll = -.2;
  p = mat2(cos(roll), sin(roll), -sin(roll), cos(roll)) * p;
  float near = 1. - exp(-uTime * .75);
  float far = mix(60., max(15.5, 21. / min(1.4, uSize.x / uSize.y)), near);
  float tilt = .17 + .035 * sin(uTime * .13) - uPointer.y * .07 + (1. - near) * .5;
  float side = uPointer.x * .3 + (1. - near) * 1.4;
  vec3 eye = far * vec3(sin(side) * cos(tilt), sin(tilt), cos(side) * cos(tilt));
  vec3 back = normalize(eye), right = normalize(cross(vec3(0., 1., 0.), back)), up = cross(back, right);
  vec3 v = normalize(right * p.x + up * p.y - back * 1.85);
  vec3 x = eye;
  vec3 h = cross(x, v);
  float bend = -1.5 * dot(h, h);
  float peakTurn = (uPeak + .5) / uCount * TAU + spin();
  vec2 source = 4.6 * vec2(cos(peakTurn), sin(peakTurn));
  float flare = smoothstep(2.2, 4., uTime);
  vec3 c = vec3(0.);
  float through = 1.;
  bool lost = false;
  for (int i = 0; i < STEPS; i++) {
    float r = length(x);
    if (r < 1.02) { lost = true; break; }
    if (r > 26. && dot(x, v) > 0.) break;
    float dt = clamp(.13 * (r - .7), .035, 3.);
    vec3 a = bend * x / pow(r, 5.);
    v += a * dt;
    vec3 next = x + v * dt;
    if (x.y * next.y < 0.) {
      vec4 hit = disk(mix(x, next, x.y / (x.y - next.y)), normalize(v));
      c += through * hit.rgb;
      through *= 1. - hit.a;
    }
    float level = abs(x.y), wide = length(x.xz);
    c += through * vec3(1., .42, .14) * exp(-level * 2.6) * smoothstep(2.2, 3.2, wide) * exp(-(wide - 2.7) * .42) * min(dt, .5) * .055;
    vec2 leg = next.xz - x.xz;
    float along = dot(source - x.xz, leg) / max(dot(leg, leg), 1e-5);
    if (along > 0. && along <= 1.) {
      float y = mix(x.y, next.y, along);
      vec2 off = x.xz + leg * along - source;
      float d2 = dot(off, off);
      if (y > 0.) c += through * flare * vec3(.55, .8, 1.3) * (exp(-d2 * 60.) * 1.7 + exp(-d2 * 7.) * .34) * exp(-y * .3);
    }
    x = next;
    if (through < .02) break;
  }
  if (!lost) c += through * heavens(normalize(v));
  c *= 1.15;
  c = c * (2.51 * c + .03) / (c * (2.43 * c + .59) + .14);
  c *= 1. - .22 * dot(p * .5, p * .5);
  c += (hash(gl_FragCoord.xy + fract(uTime) * 71.) - .5) * .02;
  color = vec4(pow(max(c, 0.), vec3(.9)), 1.);
}`

export function blackHoleScene(counts: readonly number[], peak: number): SceneFactory {
  return (canvas) => shaderScene(canvas, FRAGMENT, (gl, program) => {
    const most = Math.max(1, ...counts)
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture())
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, counts.length, 1, 0, gl.RED, gl.UNSIGNED_BYTE, Uint8Array.from(counts, (count) => Math.round((count / most) ** 0.8 * 255)))
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT)
    gl.uniform1f(program.at('uCount'), counts.length)
    gl.uniform1f(program.at('uPeak'), peak)
  })
}
