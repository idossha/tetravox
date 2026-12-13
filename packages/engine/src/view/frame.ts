/**
 * §4.7 (2026-12-12): what "frame this layer" means — for `layerThumbnail` and `frameLayer`. A volume
 * is framed on the voxels it draws (its background plateau excluded, the rule `clearBackground`
 * uses), a point set on its points, anything else on its dataset; and a slice pane fits that box in
 * its own plane, so the anatomy fills the card or the pane instead of the volume's corner-to-corner
 * diagonal.
 */

import { backgroundLevel, hasBackgroundFill } from '../scene/defaults';
import { mat4 as glMat4 } from 'gl-matrix';
import type { quat } from 'gl-matrix';
import type {
  Aabb,
  Camera3D,
  Dataset,
  Layer,
  SliceView,
  vec3,
  VolumeDataset,
} from '../scene/types';
import { fitCamera, sliceBasis } from './geometry';
import { asGl, identity4 } from './m4';

/** Samples per axis the content scan reads at most; a box is all it needs. */
const SCAN_SAMPLES = 96;
/** The fitted box fills this fraction of the pane's limiting side. */
const FRAME_FILL = 0.94;

const contentCache = new WeakMap<VolumeDataset, Aabb>();

/**
 * The world box of a volume's voxels above its background plateau (frame 0), or `ds.bounds` for a
 * volume with no plateau. Cached per dataset object.
 */
export function contentBounds(ds: VolumeDataset): Aabb {
  const cached = contentCache.get(ds);
  if (cached !== undefined) return cached;
  const box = scanContent(ds) ?? ds.bounds;
  contentCache.set(ds, box);
  return box;
}

function scanContent(ds: VolumeDataset): Aabb | null {
  if (!hasBackgroundFill(ds) || ds.dtype === 'rgb24' || ds.dtype === 'rgba32') return null;
  const [nx, ny, nz] = ds.dims;
  const level = backgroundLevel(ds.stats);
  const { data, sclSlope: a, sclInter: b } = ds;
  const step = Math.max(1, Math.ceil(Math.max(nx, ny, nz) / SCAN_SAMPLES));
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (let k = 0; k < nz; k += step) {
    for (let j = 0; j < ny; j += step) {
      const row = (k * ny + j) * nx;
      for (let i = 0; i < nx; i += step) {
        if (Number(data[row + i]) * a + b <= level) continue;
        if (i < lo[0]!) lo[0] = i;
        if (j < lo[1]!) lo[1] = j;
        if (k < lo[2]!) lo[2] = k;
        if (i > hi[0]!) hi[0] = i;
        if (j > hi[1]!) hi[1] = j;
        if (k > hi[2]!) hi[2] = k;
      }
    }
  }
  if (lo[0] === Infinity) return null;
  // A sampled hit may stand for up to `step − 1` voxels beyond it on either side.
  const dims = [nx, ny, nz];
  const vlo = lo.map((v) => Math.max(0, v - step + 1));
  const vhi = hi.map((v, i) => Math.min(dims[i]! - 1, v + step - 1));
  const m = ds.affine;
  const min: vec3 = [Infinity, Infinity, Infinity];
  const max: vec3 = [-Infinity, -Infinity, -Infinity];
  for (const i of [vlo[0]!, vhi[0]!])
    for (const j of [vlo[1]!, vhi[1]!])
      for (const k of [vlo[2]!, vhi[2]!])
        for (let r = 0; r < 3; r += 1) {
          const w = (m[r] ?? 0) * i + (m[4 + r] ?? 0) * j + (m[8 + r] ?? 0) * k + (m[12 + r] ?? 0);
          if (w < min[r]!) min[r] = w;
          if (w > max[r]!) max[r] = w;
        }
  return { min, max };
}

/** The box `layerThumbnail` and `frameLayer` frame a layer on; `null` when there is nothing. */
export function layerFrameBounds(layer: Layer, ds: Dataset | undefined): Aabb | null {
  if (layer.kind === 'points') {
    // A Gmsh view's dataset box is its triangles' (none for an electrode net), never its points'.
    const at = [
      ...(layer.points ?? []).map((p) => p.position),
      ...(layer.labels ?? []).map((l) => l.position),
    ];
    if (at.length > 0) {
      const r = layer.radiusMm;
      const min: vec3 = [Infinity, Infinity, Infinity];
      const max: vec3 = [-Infinity, -Infinity, -Infinity];
      for (const p of at)
        for (let i = 0; i < 3; i += 1) {
          min[i] = Math.min(min[i]!, p[i]! - r);
          max[i] = Math.max(max[i]!, p[i]! + r);
        }
      return { min, max };
    }
  }
  if (ds === undefined) return null;
  if (layer.kind === 'volume' && ds.kind === 'volume') return contentBounds(ds);
  return ds.bounds;
}

/** The centre of a box. */
export function boxCentre(b: Aabb): vec3 {
  return [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2];
}

/**
 * The slice camera that fits `box` in a `width × height` device-pixel pane with this view's
 * orientation, centred on the box: `center` measured from `anchor` (§4.5), `mmPerPx` clamped to
 * §7.5's [0.01, 20].
 */
export function framedSliceCamera(
  view: Pick<SliceView, 'normal' | 'up'>,
  box: Aabb,
  anchor: vec3,
  radiological: boolean,
  width: number,
  height: number
): SliceView['camera'] {
  const { right, up } = sliceBasis(view, radiological);
  const half = [0, 1, 2].map((i) => (box.max[i]! - box.min[i]!) / 2);
  const extent = (axis: vec3): number =>
    2 *
    (Math.abs(axis[0]) * half[0]! + Math.abs(axis[1]) * half[1]! + Math.abs(axis[2]) * half[2]!);
  const fit = Math.max(
    extent(right) / Math.max(1, width * FRAME_FILL),
    extent(up) / Math.max(1, height * FRAME_FILL)
  );
  const c = boxCentre(box);
  const d = [c[0] - anchor[0], c[1] - anchor[1], c[2] - anchor[2]];
  const dot = (v: vec3): number => v[0] * d[0]! + v[1] * d[1]! + v[2] * d[2]!;
  return {
    center: [dot(right), dot(up)],
    mmPerPx: Math.min(20, Math.max(0.01, fit)),
  };
}

/**
 * A 3D camera that fits `box`'s extent as seen from `cam`'s rotation into a `width × height` card,
 * rather than `fitCamera`'s bounding sphere, which leaves a flat point net a third of the card.
 */
export function framedCamera3D(cam: Camera3D, box: Aabb, width: number, height: number): Camera3D {
  const fitted = fitCamera(cam, box);
  const rot = identity4();
  glMat4.fromQuat(asGl(rot), cam.rotation as unknown as quat);
  const half = [0, 1, 2].map((i) => (box.max[i]! - box.min[i]!) / 2);
  const along = (c: number): number =>
    Math.abs(rot[c * 4] ?? 0) * half[0]! +
    Math.abs(rot[c * 4 + 1] ?? 0) * half[1]! +
    Math.abs(rot[c * 4 + 2] ?? 0) * half[2]!;
  const aspect = height > 0 ? width / height : 1;
  const tan = Math.tan(((fitted.fovYDeg * Math.PI) / 180) * 0.5);
  const reach = Math.max(along(1), along(0) / aspect) / FRAME_FILL;
  return { ...fitted, distance: Math.max(1, reach / Math.max(1e-3, tan) + along(2)) };
}
