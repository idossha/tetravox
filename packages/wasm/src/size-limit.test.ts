/**
 * The one-buffer size limit (§9.2): a file whose decompressed bytes cannot be one `ArrayBuffer` is
 * refused from its header, before gigabytes are read, with a message that says what would fit.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { gunzipSync, gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';

import { MAX_FRAMED_BYTES } from './framed';
import { MAX_SOURCE_BYTES, describeImageHeader, tooLargeMessage } from './size-limit';
import { loadSource, readStream } from './sources';

const DWI = fileURLToPath(new URL('../../../testdata/dwi/', import.meta.url));
const manifest = JSON.parse(readFileSync(`${DWI}manifest.json`, 'utf8')) as {
  cases: Record<string, { worker_error?: { contains: string[] } }>;
};

/** A NIfTI-1 header of `dim` and `datatype`, padded to `total` bytes. */
function nifti1(
  dim: number[],
  datatype: number,
  bitpix: number,
  le = true,
  total = 352
): Uint8Array {
  const b = new Uint8Array(total);
  const v = new DataView(b.buffer);
  v.setInt32(0, 348, le);
  [dim.length, ...dim, ...Array(7 - dim.length).fill(1)].forEach((d, i) =>
    v.setInt16(40 + 2 * i, d, le)
  );
  v.setInt16(70, datatype, le);
  v.setInt16(72, bitpix, le);
  v.setFloat32(108, 352, le);
  b.set(new TextEncoder().encode('n+1\0'), 344);
  return b;
}

function nifti2(dim: number[], datatype: number): Uint8Array {
  const b = new Uint8Array(544);
  const v = new DataView(b.buffer);
  v.setInt32(0, 540, true);
  b.set(new TextEncoder().encode('n+2\0\r\n\x1a\n'), 4);
  v.setInt16(12, datatype, true);
  v.setInt16(14, 32, true);
  [dim.length, ...dim, ...Array(7 - dim.length).fill(1)].forEach((d, i) =>
    v.setBigInt64(16 + 8 * i, BigInt(d), true)
  );
  v.setBigInt64(168, 544n, true);
  return b;
}

function mgh(dims: number[], frames: number, type: number): Uint8Array {
  const b = new Uint8Array(284);
  const v = new DataView(b.buffer);
  v.setInt32(0, 1, false);
  dims.forEach((d, i) => v.setInt32(4 + 4 * i, d, false));
  v.setInt32(16, frames, false);
  v.setInt32(20, type, false);
  return b;
}

function stream(
  bytes: Uint8Array,
  chunk = 4096,
  pulls?: { n: number }
): ReadableStream<Uint8Array> {
  let at = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (pulls) pulls.n += 1;
      if (at >= bytes.length) return controller.close();
      controller.enqueue(bytes.subarray(at, Math.min(at + chunk, bytes.length)));
      at += chunk;
    },
  });
}

describe('describeImageHeader', () => {
  it('reads an HCP-sized NIfTI-1 series in either byte order', () => {
    for (const le of [true, false]) {
      const s = describeImageHeader(nifti1([145, 174, 145, 288], 16, 32, le));
      expect(s).toMatchObject({ format: 'NIfTI-1', dims: [145, 174, 145], nvols: 288 });
      expect(s?.dtype).toBe('float32');
      expect(s?.needed).toBe(352 + 145 * 174 * 145 * 288 * 4);
    }
  });

  it('reads NIfTI-2, whose dims are 64-bit, and multiplies every axis past the third', () => {
    const s = describeImageHeader(nifti2([96, 96, 60, 1, 3], 16));
    expect(s).toMatchObject({ format: 'NIfTI-2', dims: [96, 96, 60], nvols: 3, dataOffset: 544 });
  });

  it('reads an MGH header (big-endian, data at 284)', () => {
    const s = describeImageHeader(mgh([256, 256, 256], 2, 3));
    expect(s).toMatchObject({ format: 'MGH', nvols: 2, dtype: 'float32' });
    expect(s?.needed).toBe(284 + 256 ** 3 * 2 * 4);
  });

  it('says nothing about bytes it does not recognise', () => {
    expect(describeImageHeader(new Uint8Array(600))).toBeNull();
    expect(describeImageHeader(new TextEncoder().encode('$MeshFormat\n4.1 0 8\n'))).toBeNull();
  });
});

describe('tooLargeMessage', () => {
  it('names the size, the limit, how many volumes fit, and the commands that extract them', () => {
    const shape = describeImageHeader(nifti1([145, 174, 145, 288], 16, 32))!;
    const m = tooLargeMessage('dwi.nii.gz', shape.needed, shape);
    expect(m).toContain('3.92 GiB');
    expect(m).toContain('145×174×145×288 float32');
    expect(m).toContain('2.00 GiB');
    expect(m).toContain('146 of its 288 volumes');
    expect(m).toContain('fslroi dwi.nii.gz part.nii.gz 0 146');
    expect(m).toContain('mrconvert dwi.nii.gz -coord 3 0:145 part.nii.gz');
  });

  it('names the 16 GiB a series is read in, and what fits in it', () => {
    const shape = describeImageHeader(nifti1([145, 174, 145, 600], 64, 64))!;
    const m = tooLargeMessage('dwi.nii.gz', shape.needed, shape, MAX_FRAMED_BYTES);
    expect(m).toContain('16.35 GiB');
    expect(m).toContain('at most 16.00 GiB, one volume at a time');
    expect(m).toContain('587 of its 600 volumes');
    expect(m).not.toContain('2.00 GiB');
  });

  it('suggests resampling when even one volume is too large', () => {
    const shape = describeImageHeader(nifti1([2048, 2048, 200], 16, 32))!;
    expect(tooLargeMessage('ct.nii', shape.needed, shape)).toContain('mrgrid');
  });
});

describe('readStream size limit', () => {
  it('refuses from the header and reads no further', async () => {
    const head = nifti1([145, 174, 145, 288], 16, 32, true, 64 * 1024);
    const pulls = { n: 0 };
    const read = readStream('dwi.nii', stream(head, 4096, pulls), 4214419552);
    await expect(read).rejects.toMatchObject({ code: 'unsupported' });
    await expect(read).rejects.toThrow(/146 of its 288 volumes/);
    expect(pulls.n, 'the reader must stop at the header').toBeLessThanOrEqual(2);
  });

  // As the worker reads them: a series over 2 GiB is read one volume at a time (§9.2), so the
  // 3.9 GiB claim gets past the size gate and is found cut short; the 16.4 GiB one does not.
  for (const name of ['big_claim_3p9GiB.nii.gz', 'big_claim_16p4GiB.nii.gz']) {
    it(`refuses ${name} with the words its manifest requires`, async () => {
      const want = manifest.cases[name]!.worker_error!.contains;
      const bytes = new Uint8Array(readFileSync(`${DWI}${name}`));
      const read = readStream(name, stream(bytes), bytes.length, undefined, { framed: true });
      for (const needle of want) await expect(read).rejects.toThrow(needle);
    });
  }

  it('without frames, a series over 2 GiB is refused from its header', async () => {
    const name = 'big_claim_3p9GiB.nii.gz';
    const bytes = new Uint8Array(readFileSync(`${DWI}${name}`));
    const read = readStream(name, stream(bytes), bytes.length);
    await expect(read).rejects.toThrow('146 of its 288 volumes');
  });

  it('refuses past the limit even without a header it recognises', async () => {
    const read = readStream('blob.nii', stream(new Uint8Array(5000)), 0, undefined, {
      limit: 3000,
    });
    await expect(read).rejects.toMatchObject({ code: 'unsupported' });
  });

  it('lets a file under the limit through untouched', async () => {
    const head = nifti1([4, 4, 4], 16, 32, true, 352 + 256);
    expect(await readStream('ok.nii', stream(head), head.length)).toEqual(head);
    expect(MAX_SOURCE_BYTES).toBe(2 ** 31 - 2 ** 21);
  });
});

describe('gzip containers', () => {
  const raw = new Uint8Array(20_000).map((_, i) => (i * 13) & 0xff);
  const gz = gzipSync(raw);

  it('words a truncated gzip as an incomplete file, `io` and not a crash', async () => {
    const read = readStream('cut.nii.gz', stream(gz.subarray(0, gz.length >> 1)), 0);
    await expect(read).rejects.toMatchObject({ code: 'io' });
    await expect(read).rejects.toThrow(/incomplete/);
  });

  it('hands a multi-member gzip to wasm undecoded rather than failing the load', async () => {
    const two = new Uint8Array([
      ...gzipSync(raw.subarray(0, 5000)),
      ...gzipSync(raw.subarray(5000)),
    ]);
    const out = await loadSource({ kind: 'bytes', name: 'two.nii.gz', bytes: two.buffer });
    // The browser stream stops at the first member; the fallback passes the whole file on, and
    // `tvx-nifti` inflates every member (crates/tvx-nifti/tests/dwi_fixtures.rs).
    const whole = out.bytes.length === raw.length ? out.bytes : gunzipSync(out.bytes);
    expect(new Uint8Array(whole)).toEqual(raw);
  });
});
