import { NOISE_GLSL, shaderScene, type SceneFactory } from './gl-kit'

// 写实：日出海面。年份立在海平线上逆着光，倒影由浪面反射算出来。
const FRAGMENT = `#version 300 es
precision highp float;
in vec2 vUv;
uniform vec2 uSize;
uniform vec2 uPointer;
uniform float uTime;
uniform sampler2D uText;
uniform float uTextAspect;
out vec4 color;
${NOISE_GLSL}
const float CREST = .52;
const vec3 SUN = normalize(vec3(.04, .052, 1.));

float swell(vec2 p, int rounds) {
  float sum = 0., amp = .5, freq = .34, turn = 0., total = 0.;
  vec2 drift = vec2(0.);
  for (int i = 0; i < rounds; i++) {
    vec2 dir = vec2(sin(turn), cos(turn));
    float phase = dot(p + drift, dir) * freq + uTime * (.7 + freq * .32) + float(i) * 1.7;
    float ridge = 1. - abs(sin(phase));
    float wave = mix(ridge * ridge, .5 + .5 * sin(phase * 2.), .55);
    drift += dir * cos(phase * 2.) * amp * .34;
    sum += wave * amp;
    total += amp;
    amp *= .6;
    freq *= 1.62;
    turn += 1.93;
  }
  return sum / total * CREST;
}

vec2 letters(vec3 d) {
  if (d.z < .1) return vec2(0.);
  vec2 p = d.xy / d.z;
  vec2 box = vec2(min(.74, .46 * uSize.x / uSize.y), 0.);
  box.y = box.x * 2. / uTextAspect;
  vec2 uv = vec2(p.x / box.x * .5 + .5, 1. - (p.y + .004) / box.y);
  if (uv.x < -.2 || uv.x > 1.2 || uv.y < -.4 || uv.y > 1.4) return vec2(0.);
  float near = textureLod(uText, clamp(uv, 0., 1.), 0.).a * step(0., uv.x) * step(uv.x, 1.) * step(0., uv.y) * step(uv.y, 1.);
  if (near <= 0.) return vec2(0.);
  float around = 0.;
  for (int i = 0; i < 16; i++) {
    float turn = float(i) * 2.4, far = sqrt((float(i) + .5) / 16.) * .024;
    around += textureLod(uText, uv + vec2(cos(turn), sin(turn) * uTextAspect) * far, 2.5).a;
  }
  return vec2(near, around / 16.);
}

vec3 sky(vec3 d, bool detailed) {
  float up = max(d.y, 0.);
  float toSun = max(dot(d, SUN), 0.);
  vec3 c = mix(vec3(.98, .52, .26), vec3(.55, .42, .5), smoothstep(0., .16, up));
  c = mix(c, vec3(.13, .23, .43), smoothstep(.08, .62, up));
  c += vec3(1., .55, .22) * pow(toSun, 9.) * .5;
  c += vec3(1., .74, .42) * pow(toSun, 90.) * 1.1;
  c += vec3(1., .9, .74) * smoothstep(.99972, .99988, toSun) * 9.;
  vec2 at = d.xz / (up + .11) * .62 + vec2(uTime * .006, 0.);
  float body = fbm(at * 1.25 + 3.);
  if (detailed) body += (fbm(at * 5.2) - .5) * .24;
  float cloud = smoothstep(.47, .74, body) * smoothstep(.015, .14, up);
  float lining = smoothstep(.47, .56, body) * (1. - smoothstep(.56, .72, body));
  vec3 lit = mix(vec3(.3, .24, .34), vec3(1.15, .62, .4), pow(toSun, 3.));
  lit += vec3(1.3, .74, .4) * lining * (.25 + pow(toSun, 6.) * 1.7);
  return mix(c, lit, cloud * .82);
}

vec3 world(vec3 d, bool detailed) {
  vec3 c = sky(d, detailed);
  vec2 ink = letters(d);
  float toSun = max(dot(d, SUN), 0.);
  vec3 stone = vec3(.05, .035, .06) + vec3(.55, .24, .1) * pow(toSun, 14.);
  // 逆光时光会从边缘绕过来
  stone += vec3(1.5, .72, .3) * (1. - smoothstep(.45, 1., ink.y)) * (.22 + pow(toSun, 8.));
  return mix(c, stone, ink.x);
}

void main() {
  vec2 p = (gl_FragCoord.xy * 2. - uSize) / uSize.y;
  float rise = 1. - exp(-uTime * .55);
  vec3 eye = vec3(uPointer.x * .5, 2.1 + uPointer.y * -.2, uTime * .5);
  vec3 d = normalize(vec3(p.x + uPointer.x * .05, p.y + .16 - uPointer.y * .03, 1.75));
  vec3 c;
  if (d.y > 0.) {
    c = world(d, true);
  } else {
    float near = (eye.y - CREST) / -d.y, far = eye.y / -d.y;
    far = min(far, 900.);
    near = min(near, far);
    float t = near, stride = (far - near) / 22., before = near;
    for (int i = 0; i < 22; i++) {
      vec3 q = eye + d * t;
      if (q.y < swell(q.xz, 5)) break;
      before = t;
      t += stride;
    }
    for (int i = 0; i < 5; i++) {
      float mid = (before + t) * .5;
      vec3 q = eye + d * mid;
      if (q.y < swell(q.xz, 7)) t = mid; else before = mid;
    }
    vec3 hit = eye + d * t;
    float e = .012 + t * .0022;
    float h = swell(hit.xz, 11);
    vec3 n = normalize(vec3(h - swell(hit.xz + vec2(e, 0.), 11), e, h - swell(hit.xz + vec2(0., e), 11)));
    n = normalize(mix(n, vec3(0., 1., 0.), smoothstep(8., 170., t) * .93));
    vec3 r = reflect(d, n);
    r.y = abs(r.y);
    float fresnel = .03 + .97 * pow(1. - max(dot(-d, n), 0.), 5.);
    vec3 deep = vec3(.012, .045, .075) + vec3(.05, .16, .15) * smoothstep(.1, CREST, h) * .8;
    c = deep + world(normalize(r), false) * min(fresnel, .9);
    c += vec3(1.4, .8, .42) * pow(max(dot(normalize(r), SUN), 0.), 420.) * 5.;
    c = mix(c, vec3(.82, .47, .33), smoothstep(120., 900., t) * .5);
  }
  c *= .35 + .75 * rise;
  c = c * (2.51 * c + .03) / (c * (2.43 * c + .59) + .14);
  c *= 1. - .3 * dot(p * .52, p * .52);
  c += (hash(gl_FragCoord.xy + fract(uTime) * 91.) - .5) * .022;
  color = vec4(pow(max(c, 0.), vec3(.92)), 1.);
}`

export function dawnScene(text: string, font: (size: number) => string): SceneFactory {
  return (canvas) => {
    const sheet = document.createElement('canvas')
    const paint = sheet.getContext('2d')
    if (!paint) return null
    const size = 400
    paint.font = font(size)
    const measured = paint.measureText(text)
    sheet.width = Math.ceil(measured.width) + 24
    sheet.height = Math.ceil(measured.actualBoundingBoxAscent + measured.actualBoundingBoxDescent)
    paint.font = font(size)
    paint.fillText(text, 12, measured.actualBoundingBoxAscent)
    return shaderScene(canvas, FRAGMENT, (gl, program) => {
      gl.bindTexture(gl.TEXTURE_2D, gl.createTexture())
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, sheet)
      gl.generateMipmap(gl.TEXTURE_2D)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR)
      gl.uniform1f(program.at('uTextAspect'), sheet.width / sheet.height)
    })
  }
}
