/**
 * §7.3's thick-slab projection, the GLSL half: replaces `LADDER_DECODE` in the `SLAB` variant of
 * the slice program, so the plain slice compiles exactly as before. Each tap is decoded to physical
 * units by the ladder's own multiply and then projected, so the threshold and the LUT see the
 * projected value. Taps outside the volume are skipped, not read as zero. `textureLod` because a
 * loop that breaks per fragment is non-uniform control flow, where `texture`'s implicit derivatives
 * are undefined; the 3D texture has one level, so it samples what `texture` would.
 */

/**
 * The most taps one fragment takes. 64 holds §9.1 row 14 with a slab on every pane of a 256³ volume
 * (`docs/BENCHMARKS.md`, 2026-12-12); a thicker slab is clamped to `(SLAB_MAX_TAPS − 1)` voxels.
 */
export const SLAB_MAX_TAPS = 64;

export const SLAB_UNIFORMS = `uniform int uSlabMode;       // 0 = max, 1 = min, 2 = mean
uniform int uSlabTaps;       // 1..SLAB_MAX_TAPS, centred on the plane
uniform vec3 uSlabStep;      // texture-coordinate step between taps, along the plane normal`;

export const SLAB_DECODE = `float v = 0.0;
    int slabCount = 0;
    float slabHalf = 0.5 * float(uSlabTaps - 1);
    for (int i = 0; i < ${SLAB_MAX_TAPS}; ++i) {
      if (i >= uSlabTaps) break;
      vec3 t = tc + uSlabStep * (float(i) - slabHalf);
      if (any(lessThan(t, vec3(0.0))) || any(greaterThan(t, vec3(1.0)))) continue;
      float s = textureLod(uVol, t, 0.0).r * uValueScale + uValueOffset;
      if (slabCount == 0) v = s;
      else if (uSlabMode == 0) v = max(v, s);
      else if (uSlabMode == 1) v = min(v, s);
      else v += s;
      slabCount += 1;
    }
    if (slabCount == 0) discard;
    if (uSlabMode == 2) v /= float(slabCount);`;
