/**
 * §7.3.1's volume raycast program: one full-pane triangle per raycast layer.
 *
 * Each fragment rebuilds its own ray from `uInvViewProj` (near plane → far plane), so the
 * orthographic and the perspective camera, and an eye inside the box, are one code path. The ray is
 * clipped to the volume's box in **texture space**: the affine maps a world segment to a texture
 * segment linearly, so the slab test runs against `[0,1]³` for any affine, oblique or mirrored, and
 * `t` means the same thing in both spaces. `render/raycast-math.ts` is the CPU statement of the same
 * ray set-up, and its unit tests are what pin it.
 *
 * Values go through the slice's own chain — `LADDER_DECODE`, `VALUE_GATE`, `LUT_SAMPLE` — so a
 * pixel of the 3D rendering is a colour the 2D slice could have drawn for that value.
 *
 * The ray ends at the pane's opaque depth (`uDepth`, a single-sample copy of the depth buffer taken
 * before this pass): the far end is the world point that depth unprojects to, so geometry inside or
 * in front of the volume hides what is behind it.
 */

import {
  PRECISION_FLOAT,
  PRECISION_INT,
  PRECISION_SAMPLER2D,
  PRECISION_SAMPLER3D,
  VERSION,
} from './chunks/caps';
import {
  LADDER_UNIFORMS,
  VALUE_GATE,
  VALUE_GATE_UNIFORMS,
  WORLD_TO_TEXCOORD_UNIFORMS,
} from './chunks/ladder';
import { LUT_SAMPLE, LUT_UNIFORMS } from './chunks/lut';

/** The hard cap on samples per ray; a longer ray takes longer steps instead (§7.3.1). */
export const RAYCAST_MAX_STEPS = 1024;

/** A triangle covering the viewport, from `gl_VertexID` alone. */
export const RAYCAST_VS = `${VERSION}
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

export const RAYCAST_FS = `${VERSION}
${PRECISION_FLOAT}
${PRECISION_INT}
${PRECISION_SAMPLER3D}
${PRECISION_SAMPLER2D}
uniform sampler3D uVol;
uniform sampler2D uDepth;    // the pane's opaque depth, single-sample, canvas-sized
${WORLD_TO_TEXCOORD_UNIFORMS}
${LADDER_UNIFORMS}
${LUT_UNIFORMS}
${VALUE_GATE_UNIFORMS}
uniform mat4 uInvViewProj;
uniform vec4 uViewport;      // pane x, y, width, height in device px
uniform float uStepMm;       // the wanted step: half the smallest voxel
uniform float uOpacity;
uniform int uMode;           // 0 = MIP, 1 = composite
uniform vec3 uRamp;          // composite: (lo, hi, opacity per mm at hi), physical units
out vec4 fragColor;

// §4.2's gate as a predicate: false exactly where the slice would discard.
bool tvxGate(inout float v, out float gateAlpha) {
  ${VALUE_GATE.replace(/discard/g, 'return false').replace('float gateAlpha =', 'gateAlpha =')}
  return true;
}

vec4 tvxLut(float v) {
  ${LUT_SAMPLE}
  return c;
}

vec3 tvxWorld(vec2 ndc, float z) {
  vec4 p = uInvViewProj * vec4(ndc, z, 1.0);
  return p.xyz / p.w;
}

vec3 tvxTexcoord(vec3 world) {
  return ((uInvAffine * vec4(world, 1.0)).xyz + vec3(0.5)) / uDims;
}

void main() {
  vec2 ndc = (gl_FragCoord.xy - uViewport.xy) / uViewport.zw * 2.0 - 1.0;
  vec3 pNear = tvxWorld(ndc, -1.0);
  vec3 pFar = tvxWorld(ndc, 1.0);
  vec3 a = tvxTexcoord(pNear);
  vec3 d = tvxTexcoord(pFar) - a;
  // Slab test against [0,1]^3; a zero component becomes a tiny one so the divide stays finite.
  vec3 dd = mix(d, vec3(1e-12), lessThan(abs(d), vec3(1e-12)));
  vec3 lo = (vec3(0.0) - a) / dd;
  vec3 hi = (vec3(1.0) - a) / dd;
  vec3 tmin = min(lo, hi);
  vec3 tmax = max(lo, hi);
  float t0 = max(max(tmin.x, tmin.y), max(tmin.z, 0.0));
  float t1 = min(min(tmax.x, tmax.y), min(tmax.z, 1.0));
  // Opaque geometry ends the ray: unproject the stored depth and project it onto the ray.
  float z = texelFetch(uDepth, ivec2(gl_FragCoord.xy), 0).r;
  vec3 ray = pFar - pNear;
  t1 = min(t1, dot(tvxWorld(ndc, z * 2.0 - 1.0) - pNear, ray) / dot(ray, ray));
  if (t1 <= t0) discard;

  float lenMm = length(ray) * (t1 - t0);
  // The 1e-3 keeps a whole number of steps whole through float rounding.
  int n = int(min(ceil(lenMm / uStepMm - 1e-3), ${RAYCAST_MAX_STEPS}.0));
  n = max(n, 1);
  float dt = (t1 - t0) / float(n);
  float dMm = lenMm / float(n);

  if (uMode == 1) {
    // Front to back, premultiplied; each step's alpha is corrected to its length (§7.3.1).
    vec3 acc = vec3(0.0);
    float accA = 0.0;
    float span = uRamp.y - uRamp.x;
    for (int i = 0; i < ${RAYCAST_MAX_STEPS}; i++) {
      if (i >= n || accA >= 0.99) break;
      vec3 tc = a + d * (t0 + (float(i) + 0.5) * dt);
      float v = texture(uVol, tc).r * uValueScale + uValueOffset;
      float gateAlpha;
      if (!tvxGate(v, gateAlpha)) continue;
      float perMm = span > 0.0 ? uRamp.z * clamp((v - uRamp.x) / span, 0.0, 1.0)
                               : (v >= uRamp.x ? uRamp.z : 0.0);
      if (perMm <= 0.0) continue;
      vec4 c = tvxLut(v);
      float alpha = (perMm >= 1.0 ? 1.0 : 1.0 - pow(1.0 - perMm, dMm)) * c.a * gateAlpha;
      acc += (1.0 - accA) * alpha * c.rgb;
      accA += (1.0 - accA) * alpha;
    }
    if (accA <= 0.0) discard;
    fragColor = vec4(acc / accA, accA * uOpacity);
    return;
  }

  bool hit = false;
  float best = 0.0;
  float bestAlpha = 0.0;
  for (int i = 0; i < ${RAYCAST_MAX_STEPS}; i++) {
    if (i >= n) break;
    vec3 tc = a + d * (t0 + (float(i) + 0.5) * dt);
    float v = texture(uVol, tc).r * uValueScale + uValueOffset;
    float gateAlpha;
    if (!tvxGate(v, gateAlpha)) continue;
    if (!hit || v > best) {
      best = v;
      bestAlpha = gateAlpha;
      hit = true;
    }
  }
  if (!hit) discard;
  vec4 c = tvxLut(best);
  if (c.a <= 0.0) discard;
  fragColor = vec4(c.rgb, c.a * bestAlpha * uOpacity);
}`;
