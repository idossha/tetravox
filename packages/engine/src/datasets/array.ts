/** A volume the caller computed, as a `DatasetSource`: the engine reads files, so this is one. */

import type { DatasetSource } from '../api';
import type { TypedArray, vec3 } from '../scene/types';

/** NIfTI-1 `datatype` codes; `bitpix` is the element size. */
const DATATYPE: Record<string, number> = {
  Uint8Array: 2,
  Int16Array: 4,
  Int32Array: 8,
  Float32Array: 16,
  Float64Array: 64,
  Int8Array: 256,
  Uint16Array: 512,
  Uint32Array: 768,
};

/**
 * `data` (`nx·ny·nz`, i fastest) on the grid `affine` places in world RAS mm: voxel → world,
 * column-major, as `VolumeDataset.affine`. For `Engine.addDataset`; `Engine.setVolumeValues` then
 * changes the values in place.
 *
 * It is read as any file is, §6.1's label test included: whole, non-negative numbers with few distinct
 * values open as a label volume. So open a map with values of the kind it will show, not with zeros.
 */
export function volumeSource(
  name: string,
  dims: vec3,
  affine: ArrayLike<number>,
  data: TypedArray
): DatasetSource {
  const datatype = DATATYPE[data.constructor.name];
  if (datatype === undefined || data.length !== dims[0] * dims[1] * dims[2])
    throw new Error(
      `${name}: ${data.length} values as ${data.constructor.name} for a ${dims.join(' × ')} grid`
    );
  const bytes = new Uint8Array(352 + data.byteLength);
  const h = new DataView(bytes.buffer);
  h.setInt32(0, 348, true);
  [3, ...dims, 1, 1, 1, 1].forEach((d, i) => h.setInt16(40 + 2 * i, d, true));
  h.setInt16(70, datatype, true);
  h.setInt16(72, data.BYTES_PER_ELEMENT * 8, true);
  h.setFloat32(76, 1, true);
  for (let c = 0; c < 3; c += 1) {
    const at = (r: number): number => affine[c * 4 + r] ?? 0;
    h.setFloat32(80 + 4 * c, Math.hypot(at(0), at(1), at(2)), true);
  }
  h.setFloat32(108, 352, true); // vox_offset
  h.setFloat32(112, 1, true); // scl_slope
  h.setUint8(123, 2); // xyzt_units: mm
  h.setInt16(254, 2, true); // sform_code: aligned
  for (let r = 0; r < 3; r += 1)
    for (let c = 0; c < 4; c += 1) h.setFloat32(280 + 16 * r + 4 * c, affine[c * 4 + r] ?? 0, true);
  bytes.set([0x6e, 0x2b, 0x31, 0], 344); // "n+1\0"
  bytes.set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength), 352);
  return {
    kind: 'bytes',
    name: /\.nii$/i.test(name) ? name : `${name}.nii`,
    bytes: bytes.buffer,
  };
}
