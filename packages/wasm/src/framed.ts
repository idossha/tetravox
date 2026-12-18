/**
 * A series larger than one buffer, read one volume at a time (§9.2, 2026-12-18).
 *
 * Chromium allocates no `ArrayBuffer` over 2³¹ − 2²¹ bytes, and wasm32 no single allocation over
 * 2³¹ − 1, so a 4D NIfTI or MGH larger than that can never be one array. Its voxels are stored
 * frame after frame, so the worker keeps each frame as its own buffer, and wasm and the UI thread
 * only ever hold the frame on screen: {@link singleFrame} rebuilds a one-volume file from the
 * series' header and one frame, which `tvx-nifti` reads like any other.
 */

import type { VolumeMeta } from '@tetravox/protocol';

import type { ImageShape } from './size-limit';

/** A series read frame by frame: `header` is bytes `[0, dataOffset)`, then `shape.nvols` frames. */
export interface FramedBytes {
  shape: ImageShape;
  header: Uint8Array;
  frames: Uint8Array[];
  frameBytes: number;
  /** What follows the voxels: MGH keeps its acquisition parameters there. */
  tail: Uint8Array;
  /** All bytes read, the voxels and anything after them. */
  length: number;
  /** §4.6's `tvxfp1` over the whole (inflated) file, as `tvx_core::fingerprint` takes it. */
  fingerprint: string;
}

/**
 * The most one file may hold when read frame by frame. Not a measured ceiling: a guard, so that a
 * 40 GB file is refused with a remedy instead of exhausting the computer's memory one frame at a
 * time. A worker held 4.1 GiB of 15 MB frames without complaint in Chromium.
 */
export const MAX_FRAMED_BYTES = 16 * 2 ** 30;

/** Bytes after the voxels kept for the fingerprint; a NIfTI or MGH tail is a few hundred bytes. */
const MAX_TAIL = 64 << 20;

export function frameBytesOf(shape: ImageShape): number {
  return shape.dims[0] * shape.dims[1] * shape.dims[2] * shape.bytesPerVoxel;
}

/**
 * The largest file of this shape that can be read one volume at a time, or `null` when it cannot
 * be: only a NIfTI or MGH series whose header and one volume fit within `limit`.
 */
export function framedCap(shape: ImageShape, limit: number): number | null {
  const format = shape.format === 'NIfTI-1' || shape.format === 'NIfTI-2' || shape.format === 'MGH';
  if (!format || shape.nvols < 2 || shape.dataOffset + frameBytesOf(shape) > limit) return null;
  return MAX_FRAMED_BYTES;
}

function parseError(message: string): Error & { code: 'parse' } {
  return Object.assign(new Error(message), { code: 'parse' as const });
}

/** Splits a stream into header, frames and tail as it arrives; nothing is ever concatenated. */
export class FrameCollector {
  readonly shape: ImageShape;
  readonly frameBytes: number;
  readonly #header: Uint8Array;
  readonly #frames: Uint8Array[] = [];
  readonly #tail: Uint8Array[] = [];
  readonly #dataEnd: number;
  #tailBytes = 0;
  #pos = 0;

  constructor(shape: ImageShape) {
    this.shape = shape;
    this.frameBytes = frameBytesOf(shape);
    this.#header = new Uint8Array(shape.dataOffset);
    this.#dataEnd = shape.dataOffset + this.frameBytes * shape.nvols;
  }

  get length(): number {
    return this.#pos;
  }

  /** Every frame the header describes has been read. */
  get complete(): boolean {
    return this.#pos >= this.#dataEnd;
  }

  push(chunk: Uint8Array): void {
    let at = 0;
    while (at < chunk.byteLength) {
      const pos = this.#pos;
      let take: number;
      if (pos < this.shape.dataOffset) {
        take = Math.min(chunk.byteLength - at, this.shape.dataOffset - pos);
        this.#header.set(chunk.subarray(at, at + take), pos);
      } else if (pos < this.#dataEnd) {
        const rel = pos - this.shape.dataOffset;
        const k = Math.floor(rel / this.frameBytes);
        const within = rel - k * this.frameBytes;
        if (within === 0) this.#frames.push(new Uint8Array(this.frameBytes));
        take = Math.min(chunk.byteLength - at, this.frameBytes - within);
        this.#frames[k]!.set(chunk.subarray(at, at + take), within);
      } else {
        take = chunk.byteLength - at;
        this.#tailBytes += take;
        if (this.#tailBytes > MAX_TAIL) {
          throw parseError(
            `the file continues ${this.#tailBytes} bytes past the voxel data its header describes`
          );
        }
        this.#tail.push(chunk.slice(at));
      }
      at += take;
      this.#pos += take;
    }
  }

  finish(): FramedBytes {
    const s = this.shape;
    if (this.#pos < this.#dataEnd) {
      throw parseError(
        `truncated: the header describes ${s.nvols} volumes of ${s.dims.join('×')} ${s.dtype} ` +
          `(${this.#dataEnd - s.dataOffset} B from byte ${s.dataOffset}), but the file holds only ` +
          `${this.#pos} B — it was cut short, by an interrupted download or copy, or its header is wrong`
      );
    }
    const segments = [this.#header, ...this.#frames, ...this.#tail];
    const tail = new Uint8Array(this.#tailBytes);
    let at = 0;
    for (const t of this.#tail) {
      tail.set(t, at);
      at += t.byteLength;
    }
    return {
      shape: s,
      header: this.#header,
      frames: this.#frames,
      frameBytes: this.frameBytes,
      tail,
      length: this.#pos,
      fingerprint: fingerprintOf(segments, this.#pos),
    };
  }
}

// ---------------------------------------------------------------------------------------------
// `tvxfp1` (crates/tvx-core/src/fingerprint.rs, normative there), over bytes held in pieces
// ---------------------------------------------------------------------------------------------

const FULL_LIMIT = 8 * 1024 * 1024;
const CHUNK = 1024 * 1024;

/** FNV-1a-64 on two 32-bit halves: `h × (2⁴⁰ + 0x1b3)` is `lo × 0x1b3` plus `lo << 40`. */
function fnv(h: { hi: number; lo: number }, bytes: Uint8Array): void {
  let { hi, lo } = h;
  for (let i = 0; i < bytes.length; i++) {
    lo = (lo ^ bytes[i]!) >>> 0;
    const t = lo * 0x1b3;
    hi = (hi * 0x1b3 + Math.floor(t / 4294967296) + ((lo << 8) >>> 0)) >>> 0;
    lo = t >>> 0;
  }
  h.hi = hi;
  h.lo = lo;
}

function fmix64(x: bigint): bigint {
  const M = (1n << 64n) - 1n;
  x ^= x >> 33n;
  x = (x * 0xff51afd7ed558ccdn) & M;
  x ^= x >> 33n;
  x = (x * 0xc4ceb9fe1a85ec53n) & M;
  x ^= x >> 33n;
  return x;
}

/** Bytes `[a, b)` of the file the segments make up, in order. */
function* pieces(segments: Uint8Array[], a: number, b: number): Generator<Uint8Array> {
  let base = 0;
  for (const s of segments) {
    const end = base + s.byteLength;
    if (end > a && base < b) yield s.subarray(Math.max(a, base) - base, Math.min(b, end) - base);
    base = end;
    if (base >= b) return;
  }
}

/** `tvx_core::fingerprint` of the `len` bytes the segments hold. */
export function fingerprintOf(segments: Uint8Array[], len: number): string {
  const h = { hi: 0xcbf29ce4, lo: 0x84222325 };
  const lenBytes = new Uint8Array(8);
  new DataView(lenBytes.buffer).setBigUint64(0, BigInt(len), true);
  fnv(h, lenBytes);
  const mid = Math.floor(len / 2) - CHUNK / 2;
  const ranges: [number, number][] =
    len <= FULL_LIMIT
      ? [[0, len]]
      : [
          [0, CHUNK],
          [mid, mid + CHUNK],
          [len - CHUNK, len],
        ];
  for (const [a, b] of ranges) for (const p of pieces(segments, a, b)) fnv(h, p);
  const out = fmix64((BigInt(h.hi) << 32n) | BigInt(h.lo));
  const hex = (n: bigint): string => n.toString(16).padStart(16, '0');
  return `tvxfp1-${hex(BigInt(len))}-${hex(out)}`;
}

// ---------------------------------------------------------------------------------------------
// One frame as a file of its own
// ---------------------------------------------------------------------------------------------

function littleEndian(header: Uint8Array, offset: number, size: number): boolean {
  const v = new DataView(header.buffer, header.byteOffset, header.byteLength);
  return v.getInt32(offset, true) === size;
}

/** The series' header with one volume where it said `nvols`, then frame `k`, then the tail. */
export function singleFrame(f: FramedBytes, k: number): Uint8Array {
  const frame = f.frames[k];
  if (frame === undefined) throw parseError(`volume index ${k} of ${f.frames.length} volumes`);
  const out = new Uint8Array(f.header.byteLength + f.frameBytes + f.tail.byteLength);
  out.set(f.header);
  out.set(frame, f.header.byteLength);
  out.set(f.tail, f.header.byteLength + f.frameBytes);
  const v = new DataView(out.buffer);
  if (f.shape.format === 'NIfTI-1') {
    const le = littleEndian(out, 0, 348);
    for (let i = 4; i < 8; i++) v.setInt16(40 + 2 * i, 1, le);
  } else if (f.shape.format === 'NIfTI-2') {
    const le = littleEndian(out, 0, 540);
    for (let i = 4; i < 8; i++) v.setBigInt64(16 + 8 * i, 1n, le);
  } else {
    v.setInt32(16, 1, false);
  }
  return out;
}

/** `VolumeMeta.headerJson` of the one-volume file, with the series' own volume count put back. */
export function seriesHeaderJson(json: string, f: FramedBytes): string {
  let h: Record<string, unknown>;
  try {
    h = JSON.parse(json) as Record<string, unknown>;
  } catch {
    return json;
  }
  const v = new DataView(f.header.buffer, f.header.byteOffset, f.header.byteLength);
  if (f.shape.format === 'NIfTI-1' && Array.isArray(h['dim'])) {
    const le = littleEndian(f.header, 0, 348);
    h['dim'] = Array.from({ length: 8 }, (_, i) => v.getInt16(40 + 2 * i, le));
  } else if (f.shape.format === 'NIfTI-2' && Array.isArray(h['dim'])) {
    const le = littleEndian(f.header, 0, 540);
    h['dim'] = Array.from({ length: 8 }, (_, i) => Number(v.getBigInt64(16 + 8 * i, le)));
  } else if (f.shape.format === 'MGH' && 'nframes' in h) {
    h['nframes'] = f.shape.nvols;
  }
  return JSON.stringify(h);
}

/** wasm read one volume of the series; make `meta` describe the series it came from. */
export function asSeries(meta: VolumeMeta, f: FramedBytes): void {
  meta.nvols = f.shape.nvols;
  meta.fingerprint = f.fingerprint;
  meta.headerJson = seriesHeaderJson(meta.headerJson, f);
  meta.framed = true;
}
