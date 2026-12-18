/**
 * The one-buffer size limit on a dataset's decompressed bytes, and the message that explains it.
 *
 * A file is read into a single `ArrayBuffer` before it reaches wasm (§5), and Chromium will not
 * allocate one larger than PartitionAlloc's direct-map ceiling, 2^31 − 2^21 bytes. Measured on the
 * packaged app: a 2,144,000,352-byte NIfTI opens and a 2,148,000,352-byte one fails with "Array buffer
 * allocation failed" — after the whole file has been read. Checking the header first turns that
 * into an immediate refusal that says what would fit.
 */

export const MAX_SOURCE_BYTES = 2 ** 31 - 2 ** 21;

/** What a volume header says about the bytes it needs. */
export interface ImageShape {
  format: 'NIfTI-1' | 'NIfTI-2' | 'MGH';
  dims: [number, number, number];
  nvols: number;
  dtype: string;
  bytesPerVoxel: number;
  dataOffset: number;
  /** `dataOffset + voxels · bytesPerVoxel`: the decompressed size the header implies. */
  needed: number;
}

const NIFTI_TYPES: Record<number, [string, number]> = {
  2: ['uint8', 1],
  256: ['int8', 1],
  4: ['int16', 2],
  512: ['uint16', 2],
  8: ['int32', 4],
  768: ['uint32', 4],
  16: ['float32', 4],
  64: ['float64', 8],
  128: ['RGB24', 3],
  2304: ['RGBA32', 4],
  32: ['complex64', 8],
  1024: ['int64', 8],
  1280: ['uint64', 8],
  1536: ['float128', 16],
  1792: ['complex128', 16],
  2048: ['complex256', 32],
};
const MGH_TYPES: Record<number, [string, number]> = {
  0: ['uint8', 1],
  1: ['int32', 4],
  3: ['float32', 4],
  4: ['int16', 2],
};

/**
 * The shape a NIfTI-1, NIfTI-2 or MGH header declares, from the first bytes of the decompressed
 * file; `null` when `head` is none of those or is too short to tell. Only for the size check and its
 * message: the wasm readers remain the authority on what the file holds.
 */
export function describeImageHeader(head: Uint8Array): ImageShape | null {
  if (head.byteLength < 4) return null;
  const v = new DataView(head.buffer, head.byteOffset, head.byteLength);
  for (const le of [true, false]) {
    const size = v.getInt32(0, le);
    if (size === 348 && head.byteLength >= 112) {
      const dim = Array.from({ length: 8 }, (_, i) => v.getInt16(40 + 2 * i, le));
      return nifti(
        'NIfTI-1',
        dim,
        v.getInt16(70, le),
        v.getInt16(72, le),
        v.getFloat32(108, le),
        352
      );
    }
    if (size === 540 && head.byteLength >= 176) {
      const dim = Array.from({ length: 8 }, (_, i) => Number(v.getBigInt64(16 + 8 * i, le)));
      const off = Number(v.getBigInt64(168, le));
      return nifti('NIfTI-2', dim, v.getInt16(12, le), v.getInt16(14, le), off, 544);
    }
  }
  if (head.byteLength >= 24 && v.getInt32(0, false) === 1) {
    const dims = [4, 8, 12].map((o) => v.getInt32(o, false));
    const frames = v.getInt32(16, false);
    const type = MGH_TYPES[v.getInt32(20, false)];
    if (type === undefined || dims.some((d) => d <= 0) || frames <= 0) return null;
    const voxels = dims[0]! * dims[1]! * dims[2]! * frames;
    return {
      format: 'MGH',
      dims: dims as [number, number, number],
      nvols: frames,
      dtype: type[0],
      bytesPerVoxel: type[1],
      dataOffset: 284,
      needed: 284 + voxels * type[1],
    };
  }
  return null;
}

function nifti(
  format: 'NIfTI-1' | 'NIfTI-2',
  dim: number[],
  datatype: number,
  bitpix: number,
  voxOffset: number,
  first: number
): ImageShape | null {
  const nd = dim[0]!;
  if (nd < 1 || nd > 7) return null;
  const axes = dim.slice(1, nd + 1);
  if (axes.slice(0, 3).some((d) => d <= 0)) return null;
  const sized = axes.map((d) => (d <= 0 ? 1 : d));
  const dims: [number, number, number] = [sized[0] ?? 1, sized[1] ?? 1, sized[2] ?? 1];
  const nvols = sized.slice(3).reduce((a, b) => a * b, 1);
  const type = NIFTI_TYPES[datatype];
  const bytesPerVoxel = type?.[1] ?? Math.max(1, Math.ceil(bitpix / 8));
  const dataOffset = Number.isFinite(voxOffset) && voxOffset >= first ? voxOffset : first;
  return {
    format,
    dims,
    nvols,
    dtype: type?.[0] ?? `datatype ${datatype}`,
    bytesPerVoxel,
    dataOffset,
    needed: dataOffset + dims[0] * dims[1] * dims[2] * nvols * bytesPerVoxel,
  };
}

const gib = (bytes: number): string => (bytes / 2 ** 30).toFixed(2);

/** The refusal a user reads: how big, the limit, and — for a series — how many volumes would fit. */
export function tooLargeMessage(
  name: string,
  needed: number,
  shape: ImageShape | null,
  cap = MAX_SOURCE_BYTES
): string {
  // `cap` is larger only for a series read one volume at a time (§9.2, `framed.ts`).
  const limit =
    cap === MAX_SOURCE_BYTES
      ? `Tetravox can hold at most ${gib(MAX_SOURCE_BYTES)} GiB of one file`
      : `Tetravox reads a series of at most ${gib(cap)} GiB, one volume at a time`;
  if (shape === null) {
    return `${name} is larger than ${gib(MAX_SOURCE_BYTES)} GiB once decompressed; ${limit}.`;
  }
  const grid = shape.dims.join('×') + (shape.nvols > 1 ? `×${shape.nvols}` : '');
  const head = `${name} needs ${gib(needed)} GiB once decompressed (${grid} ${shape.dtype}); ${limit}.`;
  const perVolume = shape.dims[0] * shape.dims[1] * shape.dims[2] * shape.bytesPerVoxel;
  const fit = Math.floor((cap - shape.dataOffset) / perVolume);
  if (shape.nvols > 1 && fit >= 1) {
    const fsl = shape.format === 'MGH' ? '' : `\`fslroi ${name} part.nii.gz 0 ${fit}\` or `;
    const out = shape.format === 'MGH' ? 'part.mgz' : 'part.nii.gz';
    return (
      `${head} ${fit} of its ${shape.nvols} volumes would fit: extract fewer first, e.g. ` +
      `${fsl}\`mrconvert ${name} -coord 3 0:${fit - 1} ${out}\` (for diffusion data, the b=0 ` +
      `volumes and one shell; \`dwiextract -shells\` keeps the gradient table).`
    );
  }
  return `${head} Crop or resample it first, e.g. \`mrgrid ${name} regrid -voxel 2 smaller.nii.gz\`.`;
}

/** The refusal as the worker throws it: `unsupported`, which fails this load without poisoning. */
export function tooLargeError(
  name: string,
  needed: number,
  shape: ImageShape | null,
  cap?: number
): Error & { code: 'unsupported' } {
  return Object.assign(new Error(tooLargeMessage(name, needed, shape, cap)), {
    code: 'unsupported' as const,
  });
}
