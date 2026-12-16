/**
 * §7.2's standing solids: one shared template per shape (`derived/electrode.ts`), instanced once per
 * point, its +Z axis on the point's normal and its foot on the point's seat. Lit like §7.4's meshes.
 */

import { PRECISION_FLOAT, VERSION } from './chunks/caps';

export const SOLIDS_VS = `${VERSION}
${PRECISION_FLOAT}
layout(location = 0) in vec3 aPos;        // template, units of R, foot at z = 0
layout(location = 1) in vec3 aNormal;
layout(location = 2) in float aTone;
layout(location = 3) in vec3 aFoot;       // per instance, world mm
layout(location = 4) in vec3 aAxis;       // per instance, outward, any length
layout(location = 5) in vec4 aColor;
layout(location = 6) in float aRadius;

uniform mat4 uViewProj;

out vec3 vNormal;
out vec3 vWorld;
out vec3 vColor;
flat out float vTone;
out float vAlpha;

void main() {
  float l = length(aAxis);
  vec3 dir = l > 0.0 ? aAxis / l : vec3(0.0, 0.0, 1.0);
  vec3 ref = abs(dir.z) < 0.9 ? vec3(0.0, 0.0, 1.0) : vec3(1.0, 0.0, 0.0);
  vec3 t = normalize(cross(ref, dir));
  mat3 frame = mat3(t, cross(dir, t), dir);
  vWorld = aFoot + frame * (aPos * aRadius);
  vNormal = frame * aNormal;
  vColor = aColor.rgb;
  vAlpha = aColor.a;
  vTone = aTone;
  gl_Position = uViewProj * vec4(vWorld, 1.0);
}`;

export const SOLIDS_FS = `${VERSION}
${PRECISION_FLOAT}
in vec3 vNormal;
in vec3 vWorld;
in vec3 vColor;
flat in float vTone;
in float vAlpha;
uniform vec3 uEye;
uniform float uAmbient;
uniform float uOpacity;
out vec4 fragColor;

void main() {
  // Albedo 0.82 and a soft highlight keep a white cap below 255 under the headlight; the housing is
  // a dark grey rather than black so its outline still shows on a black background.
  vec3 base = vColor * 0.82;
  if (vTone > 2.5) base = mix(vColor, vec3(0.06), 0.75);
  else if (vTone > 1.5) base = vColor * 0.55;
  else if (vTone > 0.5) base = vec3(0.17, 0.172, 0.19);
  vec3 n = normalize(vNormal);
  vec3 v = normalize(uEye - vWorld);
  if (dot(n, v) < 0.0) n = -n;
  float diff = max(dot(n, v), 0.0);
  float spec = pow(diff, 24.0) * 0.12;
  vec3 rgb = base * (uAmbient + (1.0 - uAmbient) * diff) + vec3(spec);
  // The housing catches a little light at grazing angles, so its silhouette is never black on black.
  if (vTone > 0.5 && vTone < 1.5) rgb += vec3(0.11) * (1.0 - diff) * (1.0 - diff);
  fragColor = vec4(rgb, vAlpha * uOpacity);
}`;
