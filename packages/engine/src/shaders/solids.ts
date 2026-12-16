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

/**
 * A standing solid in a 2D pane: its exact cross-section with the pane's plane, so a slice shows the
 * electrode the 3D pane draws, at the same seat and axis. One quad per point on the plane, round the
 * cut of the solid's bounding sphere; the fragment stage tests its (radius, height) about the axis
 * against the profile the 3D template is revolved from (`derived/electrode.ts`). Flat: the housing
 * grey below `uHousingBelow` or outside `uHousingOutside` (in R), the point's colour elsewhere, a
 * one-pixel edge (at most 0.08 R), and nothing below the skin: the skirt is for the 3D seam. A point the
 * plane misses is culled, or with §4.4's `offPlaneOpacity` drawn as its bounding disc at that alpha.
 */
export const SOLID_SLICE_NODES = 24;

export const SOLIDS_SLICE_VS = `${VERSION}
${PRECISION_FLOAT}
layout(location = 0) in vec2 aCorner;
layout(location = 1) in vec3 aFoot;
layout(location = 2) in vec3 aAxis;
layout(location = 3) in vec4 aColor;
layout(location = 4) in float aRadius;

uniform mat4 uViewProj;
uniform vec3 uRight;
uniform vec3 uUp;
uniform vec3 uNormal;
uniform float uPlaneOffset;
uniform float uHalfHeight;                // the solid's middle up the axis, in R
uniform float uBound;                     // its bounding sphere about the middle, in R
uniform float uGhostAlpha;

out vec3 vWorld;
out vec2 vCorner;
flat out vec3 vFoot;
flat out vec3 vDir;
flat out float vR;
flat out vec4 vColor;
flat out float vGhost;

void main() {
  float l = length(aAxis);
  vec3 dir = l > 0.0 ? aAxis / l : vec3(0.0, 0.0, 1.0);
  vec3 c = aFoot + dir * (uHalfHeight * aRadius);
  float rb = uBound * aRadius;
  float d = dot(uNormal, c) + uPlaneOffset;
  float rr = rb * rb - d * d;
  float r;
  vGhost = 0.0;
  if (rr > 0.0) {
    r = sqrt(rr);
  } else if (uGhostAlpha > 0.0) {
    r = rb;
    vGhost = 1.0;
  } else {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }
  vec3 world = c - uNormal * d + uRight * (aCorner.x * r) + uUp * (aCorner.y * r);
  vWorld = world;
  vCorner = aCorner;
  vFoot = aFoot;
  vDir = dir;
  vR = aRadius;
  vColor = aColor;
  gl_Position = uViewProj * vec4(world, 1.0);
}`;

export const SOLIDS_SLICE_FS = `${VERSION}
${PRECISION_FLOAT}
in vec3 vWorld;
in vec2 vCorner;
flat in vec3 vFoot;
flat in vec3 vDir;
flat in float vR;
flat in vec4 vColor;
flat in float vGhost;
uniform vec2 uProfile[${SOLID_SLICE_NODES}];
uniform int uNodes;
uniform float uHousingBelow;
uniform float uHousingOutside;
uniform float uEdgeMm;                    // the dark edge's width: one CSS pixel, in mm
uniform float uOpacity;
uniform float uGhostAlpha;
out vec4 fragColor;

void main() {
  if (vGhost > 0.5) {
    if (dot(vCorner, vCorner) > 1.0) discard;
    fragColor = vec4(vColor.rgb, vColor.a * uOpacity * uGhostAlpha);
    return;
  }
  vec3 q = vWorld - vFoot;
  float h = dot(q, vDir) / vR;
  if (h < 0.0) discard;
  vec2 p = vec2(length(q - vDir * (h * vR)) / vR, h);
  bool inside = false;
  float best = h;                         // the skin line closes the cut
  for (int i = 0; i + 1 < ${SOLID_SLICE_NODES}; i += 1) {
    if (i + 1 >= uNodes) break;
    vec2 a = uProfile[i];
    vec2 b = uProfile[i + 1];
    // Even-odd along +r; the closing edge is the axis, never to the right of the point.
    if ((a.y > p.y) != (b.y > p.y)) {
      float r = a.x + (p.y - a.y) / (b.y - a.y) * (b.x - a.x);
      if (r > p.x) inside = !inside;
    }
    if (max(a.y, b.y) <= 0.0) continue;   // the skirt and the base under the skin
    vec2 ab = b - a;
    float t = clamp(dot(p - a, ab) / max(dot(ab, ab), 1e-12), 0.0, 1.0);
    float e = length(p - a - ab * t);
    best = min(best, e);
  }
  if (!inside) discard;
  bool housing = p.y < uHousingBelow || p.x > uHousingOutside;
  vec3 base = housing ? vec3(0.17, 0.172, 0.19) : vColor.rgb;
  // A dark edge round the colour; round the housing a rim of the colour, as the 3D pane's rim light,
  // so a dark foot still shows on the black outside the head.
  // Never over 0.08 R, or in a small pane the edge is the whole cut: a dark cap on a coloured foot.
  if (best * vR < min(uEdgeMm, 0.08 * vR)) base = housing ? vColor.rgb * 0.8 : base * 0.3;
  fragColor = vec4(base, vColor.a * uOpacity);
}`;
