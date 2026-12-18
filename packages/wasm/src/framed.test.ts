/**
 * §9.2's frame-by-frame reading, against the real wasm reader. The worker's size limit is lowered
 * to one frame, so the committed 4D fixtures take the path a > 2 GiB series takes; every frame,
 * its samples, its Stats and its texture must then equal what the ordinary whole-file read gives.
 * Needs `pnpm wasm` (`pnpm test` runs it first).
 */

import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { beforeAll, describe, expect, it } from 'vitest';
import type { VolumeMeta } from '@tetravox/protocol';

import type * as Tvx from '../pkg/tvx_wasm.js';

import { asSeries, fingerprintOf, frameBytesOf, singleFrame } from './framed';
import type { FramedBytes } from './framed';
import { describeImageHeader } from './size-limit';
import { readStream } from './sources';

const WASM = fileURLToPath(new URL('../pkg/tvx_wasm_bg.wasm', import.meta.url));
const TESTDATA = fileURLToPath(new URL('../../../testdata/', import.meta.url));

/** Every committed 4D series a frame-by-frame read must reproduce: NIfTI-1 LE/BE, NIfTI-2, 5D,
 *  scaled, `vox_offset 0`, and MGH. */
const SERIES = [
  'dwi/dwi_int16_las_7vol.nii.gz',
  'dwi/dwi_masked_int16.nii.gz',
  'dwi/dwi_uint16_bigendian.nii',
  'dwi/dwi_nifti2.nii.gz',
  'dwi/dwi_5d_vector.nii.gz',
  'dwi/dwi_int16_slope_inter.nii.gz',
  'dwi/dwi_float32_ras.nii.gz',
  'dwi/hdr_vox_offset_0.nii',
  // Uncompressed: a `.mgz` is inflated by the wasm reader, not the worker, so only `.mgh` frames.
  'vol_i16_4d.mgz:mgh',
  'vol_4d.nii.gz',
];

function stream(bytes: Uint8Array, chunk = 997): ReadableStream<Uint8Array> {
  let at = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (at >= bytes.length) return controller.close();
      controller.enqueue(bytes.subarray(at, Math.min(at + chunk, bytes.length)));
      at += chunk;
    },
  });
}

function inflated(bytes: Uint8Array): Uint8Array {
  return bytes[0] === 0x1f && bytes[1] === 0x8b ? new Uint8Array(gunzipSync(bytes)) : bytes;
}

/** The limit that forces frames: the header and one frame fit, the series does not. */
function oneFrameLimit(raw: Uint8Array): number {
  const shape = describeImageHeader(raw.subarray(0, 544))!;
  return shape.dataOffset + frameBytesOf(shape);
}

async function readFramed(name: string, file: Uint8Array, limit: number): Promise<FramedBytes> {
  const got = await readStream(name, stream(file), file.length, undefined, { framed: true, limit });
  if (got instanceof Uint8Array) throw new Error(`${name} was not read frame by frame`);
  return got;
}

type Wasm = typeof Tvx;
interface Loaded {
  meta: VolumeMeta;
  data: ArrayBuffer;
  gpuBytes: ArrayBuffer;
}
interface Frame {
  stats: unknown;
  gpuBytes: ArrayBuffer;
}

const bytesOf = (b: ArrayBuffer): Uint8Array => new Uint8Array(b);

describe.skipIf(!existsSync(WASM))('a series read one volume at a time (§9.2)', () => {
  let w: Wasm;
  beforeAll(async () => {
    w = await import('../pkg/tvx_wasm.js');
    w.initSync({ module: readFileSync(WASM) });
  });
  const load = (bytes: Uint8Array): Loaded =>
    w.load_volume(bytes, undefined, true, true, 2048, false, () => {}) as Loaded;
  const frame = (handle: number, k: number): Frame =>
    w.volume_frame(handle, k, true, true, 2048, false) as Frame;

  for (const entry of SERIES) {
    const [rel, as] = entry.split(':') as [string, string | undefined];
    it(`${entry}: every frame, its samples, Stats and texture equal the whole-file read`, async () => {
      const raw = inflated(new Uint8Array(readFileSync(`${TESTDATA}${rel}`)));
      const file = as === undefined ? new Uint8Array(readFileSync(`${TESTDATA}${rel}`)) : raw;
      const name = as === undefined ? rel.split('/').pop()! : `series.${as}`;
      const f = await readFramed(name, file, oneFrameLimit(raw));
      const whole = load(raw);
      expect(f.frames).toHaveLength(whole.meta.nvols);
      expect(f.length).toBe(raw.length);
      // §4.6: the same file has the same fingerprint, whichever way it was read.
      expect(f.fingerprint).toBe(whole.meta.fingerprint);

      const one = load(singleFrame(f, 0));
      asSeries(one.meta, f);
      expect(one.meta.framed).toBe(true);
      expect(one.meta.nvols).toBe(whole.meta.nvols);
      expect(one.meta.dims).toEqual(whole.meta.dims);
      expect(one.meta.affine).toEqual(whole.meta.affine);
      expect(one.meta.isLabel).toBe(whole.meta.isLabel);
      expect(one.meta.stats).toEqual(whole.meta.stats);
      expect(JSON.parse(one.meta.headerJson)).toEqual(JSON.parse(whole.meta.headerJson));

      const per = bytesOf(one.data).length;
      expect(bytesOf(one.data)).toEqual(bytesOf(whole.data).subarray(0, per));
      for (let k = 0; k < f.frames.length; k++) {
        const { data } = w.volume_load_frame(one.meta.handle, singleFrame(f, k)) as {
          data: ArrayBuffer;
        };
        expect(bytesOf(data), `frame ${k}`).toEqual(
          bytesOf(whole.data).subarray(k * per, (k + 1) * per)
        );
        const got = frame(one.meta.handle, 0);
        const want = frame(whole.meta.handle, k);
        expect(got.stats, `frame ${k}`).toEqual(want.stats);
        expect(bytesOf(got.gpuBytes), `frame ${k}`).toEqual(bytesOf(want.gpuBytes));
      }
      w.free(one.meta.handle);
      w.free(whole.meta.handle);
    });
  }

  it('fingerprints a file over 8 MiB from its three windows, as tvx_core does', () => {
    const [nx, ny, nz] = [128, 128, 260];
    const head = new Uint8Array(352);
    const v = new DataView(head.buffer);
    v.setInt32(0, 348, true);
    [3, nx, ny, nz, 1, 1, 1, 1].forEach((d, i) => v.setInt16(40 + 2 * i, d, true));
    v.setInt16(70, 4, true);
    v.setInt16(72, 16, true);
    [1, 1, 1, 1].forEach((d, i) => v.setFloat32(76 + 4 * i, d, true));
    v.setFloat32(108, 352, true);
    head.set(new TextEncoder().encode('n+1\0'), 344);
    const voxels = new Int16Array(nx * ny * nz);
    for (let i = 0; i < voxels.length; i++) voxels[i] = (i * 2654435761) % 4093;
    const file = new Uint8Array(352 + voxels.byteLength);
    file.set(head);
    file.set(new Uint8Array(voxels.buffer), 352);
    const want = load(file).meta.fingerprint;
    // Held in pieces whose edges fall inside the windows.
    const cuts = [0, 1000, 1 << 20, file.length >> 1, file.length - 5, file.length];
    const pieces = cuts.slice(1).map((end, i) => file.subarray(cuts[i], end));
    expect(fingerprintOf(pieces, file.length)).toBe(want);
  });

  it('a frame of another shape is refused, and the volume keeps its own', async () => {
    const file = new Uint8Array(readFileSync(`${TESTDATA}dwi/dwi_int16_las_7vol.nii.gz`));
    const f = await readFramed('a.nii.gz', file, oneFrameLimit(inflated(file)));
    const one = load(singleFrame(f, 0));
    const other = inflated(new Uint8Array(readFileSync(`${TESTDATA}dwi/dwi_masked_int16.nii.gz`)));
    const g = await readFramed('b.nii.gz', other, oneFrameLimit(other));
    expect(() => w.volume_load_frame(one.meta.handle, singleFrame(g, 0))).toThrow(/cannot replace/);
    expect(frame(one.meta.handle, 0).stats).toEqual(one.meta.stats);
  });
});

describe('what a frame-by-frame read still refuses (§9.2)', () => {
  const raw = inflated(new Uint8Array(readFileSync(`${TESTDATA}dwi/dwi_int16_las_7vol.nii.gz`)));

  it('a series cut short mid-frame is truncated, not shown short', async () => {
    const cut = raw.subarray(0, raw.length - 1000);
    const read = readFramed('cut.nii', cut, oneFrameLimit(raw));
    await expect(read).rejects.toMatchObject({ code: 'parse' });
    await expect(read).rejects.toThrow(/truncated: the header describes 7 volumes/);
  });

  it('a volume that alone is over the limit is refused with the size message', async () => {
    const read = readStream('one.nii', stream(raw), raw.length, undefined, {
      framed: true,
      limit: 2000,
    });
    await expect(read).rejects.toMatchObject({ code: 'unsupported' });
  });

  it('voxels in gzip members the browser does not read are refused with a remedy', async () => {
    const two = new Uint8Array(readFileSync(`${TESTDATA}dwi/gz_two_members.nii.gz`));
    const read = readFramed('two.nii.gz', two, oneFrameLimit(inflated(two)));
    await expect(read).rejects.toMatchObject({ code: 'unsupported' });
    await expect(read).rejects.toThrow(/several gzip members.*gunzip -c two\.nii\.gz \| gzip/);
  });

  it('zero padding after the last frame is ignored', async () => {
    const padded = new Uint8Array(readFileSync(`${TESTDATA}dwi/gz_zero_padded.nii.gz`));
    // 12×14×10 float32 after a 352-byte header (testdata/dwi/manifest.json).
    const f = await readFramed('pad.nii.gz', padded, 352 + 12 * 14 * 10 * 4);
    expect(f.frames).toHaveLength(3);
  });
});
