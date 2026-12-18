/**
 * Getting a `LoadSource`'s bytes into the worker (§5, §6.5.1).
 *
 * `fetch('tetravox://file/…')` → `DecompressionStream('gzip')` when the name ends in `.gz` →
 * `Uint8Array` → WASM. **Raw file bytes never touch the UI thread and never cross IPC** (§5 rule 3):
 * this module runs only inside the dataset worker.
 *
 * The gzip decision is `.gz`-by-name, as §5 rule 4 states, but the first two bytes are checked
 * before the stream is piped: a transport that already decoded the payload (an HTTP layer answering
 * `content-encoding: gzip`, which `fetch` unwraps for us) would otherwise be fed to
 * `DecompressionStream` a second time and fail on data that is perfectly good. Peeking one chunk and
 * re-emitting it keeps the read streaming.
 */

import type { LoadSource, Phase } from '@tetravox/protocol';

import { FrameCollector, framedCap } from './framed';
import type { FramedBytes } from './framed';
import { MAX_SOURCE_BYTES, describeImageHeader, tooLargeError } from './size-limit';

/** Bytes-so-far reporter; `total` is 0 when the length is unknown. */
export type ReadProgress = (phase: Phase, done: number, total: number) => void;

/** One dataset's bytes plus whatever role-keyed sidecars came with it (§6.5.1). */
export interface LoadedBytes {
  name: string;
  /** Empty when the file was read frame by frame: then `framed` holds it (§9.2). */
  bytes: Uint8Array;
  framed?: FramedBytes;
  lut?: Uint8Array;
  opt?: Uint8Array;
}

/**
 * The file name a `LoadSource` implies — what `.gz` sniffing and `MeshMeta.name` both key on.
 *
 * **Decode first, then take the last segment.** `tetravox://file/…` (§5 directive A2) is built with
 * `encodeURIComponent(path)`, so every separator in a real app URL is `%2F` and the last *literal*
 * `/` is the one after `file`. Splitting before decoding therefore returned the whole absolute path
 * — `/Users/…/m2m_ernie/T1.nii.gz` as the "file name" — which is what §8's layer panel, the info
 * panel, a colour bar's title and a scene's default file name all read. It went unseen because the
 * §11 harness serves the reference dataset over Vite's `/@fs/<abs path>`, whose separators are
 * literal and which therefore takes the basename correctly either way.
 *
 * A backslash counts as a separator too, for a Windows path that reached a URL.
 */
export function sourceName(source: LoadSource): string {
  if (source.kind === 'file') return source.file.name;
  if (source.kind === 'bytes') return source.name;
  const url = source.url.replace(/[?#].*$/, '');
  let path: string;
  try {
    path = decodeURIComponent(url);
  } catch {
    path = url;
  }
  return path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1);
}

function concat(chunks: Uint8Array[], total: number): Uint8Array {
  if (chunks.length === 1 && chunks[0] !== undefined && chunks[0].byteLength === total) {
    return chunks[0];
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}

/** The NIfTI-2 header plus its extension flag: enough of the head to read any supported header. */
const HEAD_BYTES = 544;

/**
 * The one exception `loadSource` recovers from: `DecompressionStream` stops at the end of the first
 * gzip member, so a file of several members (or with padding after one) is read again undecoded and
 * inflated whole in wasm.
 */
class TrailingGzipData extends Error {}

/** A failed `read()` as the user should see it — `io`, never the `panic` that poisons a worker. */
function readError(name: string, cause: unknown): Error {
  const message = cause instanceof Error ? cause.message : String(cause);
  const code = String((cause as { code?: unknown }).code ?? '');
  // Chromium: "Junk found after end of compressed data." / "Compressed input was truncated."
  // Node: ERR_TRAILING_JUNK_AFTER_STREAM_END / Z_BUF_ERROR.
  if (/junk found after/i.test(message) || code === 'ERR_TRAILING_JUNK_AFTER_STREAM_END') {
    return new TrailingGzipData(message);
  }
  if (/compressed input was truncated|unexpected end/i.test(message) || code === 'Z_BUF_ERROR') {
    return ioError(
      `${name} is incomplete: its gzip data ends early, so the file was cut short ` +
        `(an interrupted download or copy). \`gzip -t\` reports the same; get the file again.`
    );
  }
  if (code === 'io') return cause as Error;
  return ioError(`${name}: ${message}`);
}

async function drain(
  stream: ReadableStream<Uint8Array>,
  phase: Phase,
  total: number,
  onProgress?: ReadProgress,
  name = 'file',
  limit = MAX_SOURCE_BYTES,
  framed = false
): Promise<Uint8Array | FramedBytes> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let collector: FrameCollector | null = null;
  let done = 0;
  let reported = 0;
  let checked = false;
  const refuse = async (needed: number, cap?: number): Promise<never> => {
    const head = concat(chunks, done).subarray(0, HEAD_BYTES);
    await reader.cancel().catch(() => {});
    throw tooLargeError(name, needed, describeImageHeader(head), cap);
  };
  // `Content-Length` is the length **on the wire**. A transport that sets `content-encoding: gzip`
  // (vite's static middleware does exactly that for a `.nii.gz`) hands `fetch` more decoded bytes
  // than it announced, and a progress bar that runs past 100 % is worse than one with no total at
  // all — so the moment `done` passes it, the denominator becomes "unknown".
  let bound = total;
  for (;;) {
    let step: ReadableStreamReadResult<Uint8Array>;
    try {
      step = await reader.read();
    } catch (cause) {
      const error = readError(name, cause);
      if (collector === null || !(error instanceof TrailingGzipData)) throw error;
      // Chromium stops at the end of the first gzip member. With every frame read, what follows
      // is padding or more members past the voxels; without, the voxels are in members it skips.
      if (!collector.complete) throw severalMembers(name);
      break;
    }
    if (step.done) break;
    const chunk = step.value;
    done += chunk.byteLength;
    if (collector !== null) collect(collector, chunk, name);
    else chunks.push(chunk);
    // The header says how big the file will be before the bytes do: refuse at once, not after
    // reading gigabytes into memory. Past the limit without a recognisable header, refuse anyway.
    // A 4D NIfTI or MGH whose frames each fit is read frame by frame instead (§9.2).
    if (!checked && done >= HEAD_BYTES) {
      checked = true;
      const shape = describeImageHeader(concat(chunks, done).subarray(0, HEAD_BYTES));
      if (shape !== null && shape.needed > limit) {
        const cap = framed ? framedCap(shape, limit) : null;
        if (cap === null || shape.needed > cap) await refuse(shape.needed, cap ?? undefined);
        collector = new FrameCollector(shape);
        collect(collector, concat(chunks, done), name);
        chunks.length = 0;
      }
      if (collector === null && total > limit) await refuse(total);
    }
    if (collector === null && done > limit) await refuse(done);
    if (done > bound) bound = 0;
    // Throttled so a 492 MB read does not post ten thousand messages; the first chunk always
    // reports, which is what makes progress visible inside §9.1 row 6's 200 ms.
    if (onProgress && (reported === 0 || done - reported >= 4 << 20)) {
      reported = done;
      onProgress(phase, done, bound);
    }
  }
  if (!checked && total > limit) await refuse(total);
  if (onProgress) onProgress(phase, done, bound);
  return collector !== null ? collector.finish() : concat(chunks, done);
}

/** A frame that cannot be allocated is the computer's memory, said as such (§9.2). */
function collect(collector: FrameCollector, chunk: Uint8Array, name: string): void {
  try {
    collector.push(chunk);
  } catch (cause) {
    if (!(cause instanceof RangeError)) throw cause;
    const gib = (collector.shape.needed / 2 ** 30).toFixed(2);
    throw Object.assign(
      new Error(
        `${name} needs ${gib} GiB of memory to open one volume at a time, and this computer ` +
          `could not give it after ${(collector.length / 2 ** 30).toFixed(2)} GiB; close other ` +
          'datasets or extract fewer volumes first (`fslroi`, `mrconvert -coord 3`)'
      ),
      { code: 'unsupported' as const }
    );
  }
}

function severalMembers(name: string): Error & { code: 'unsupported' } {
  return Object.assign(
    new Error(
      `${name} is made of several gzip members, which Tetravox can only read from a file under ` +
        `2 GiB once decompressed; recompress it as one, e.g. \`gunzip -c ${name} | gzip > ` +
        'one.nii.gz`'
    ),
    { code: 'unsupported' as const }
  );
}

/**
 * Drain `body`, inflating when `name` ends in `.gz` **and** the payload really starts with the gzip
 * magic. The first chunk is peeked and re-emitted, so nothing is buffered ahead of the pipe.
 */
export async function readStream(
  name: string,
  body: ReadableStream<Uint8Array>,
  total: number,
  onProgress?: ReadProgress,
  opts: ReadOpts = {}
): Promise<Uint8Array | FramedBytes> {
  const label = baseName(name);
  const limit = opts.limit ?? MAX_SOURCE_BYTES;
  const framed = opts.framed === true;
  if (!name.toLowerCase().endsWith('.gz') || opts.inflate === false) {
    return drain(body, 'read', total, onProgress, label, limit, framed);
  }
  const reader = body.getReader();
  const first = await reader.read();
  const head: Uint8Array = first.value ?? new Uint8Array(0);
  const rest = new ReadableStream<Uint8Array>({
    start(controller) {
      if (head.byteLength > 0) controller.enqueue(head);
      if (first.done) controller.close();
    },
    async pull(controller) {
      const step = await reader.read();
      if (step.done) controller.close();
      else controller.enqueue(step.value);
    },
    cancel(reason) {
      void reader.cancel(reason);
    },
  });
  const gzipped = head.byteLength >= 2 && head[0] === 0x1f && head[1] === 0x8b;
  if (!gzipped) return drain(rest, 'read', total, onProgress, label, limit, framed);
  // The DOM lib types `DecompressionStream.writable` as `WritableStream<BufferSource>`, which is
  // wider than the `Uint8Array` this pipe carries, so `pipeThrough` will not unify them. The cast
  // narrows the declaration, not the data — every chunk written really is a `Uint8Array`.
  const gunzip = new DecompressionStream('gzip') as unknown as ReadableWritablePair<
    Uint8Array,
    Uint8Array
  >;
  return drain(rest.pipeThrough(gunzip), 'inflate', 0, onProgress, label, limit, framed);
}

/** The last path segment, for messages: a `bytes` source's name may still carry a directory. */
function baseName(name: string): string {
  return name.slice(Math.max(name.lastIndexOf('/'), name.lastIndexOf('\\')) + 1);
}

/** A source as a fresh stream, inflated when it is gzip. `length` is null when it cannot be known. */
export async function openStream(
  source: LoadSource
): Promise<{ stream: ReadableStream<Uint8Array>; length: number | null }> {
  const name = sourceName(source);
  let body: ReadableStream<Uint8Array>;
  let length: number | null;
  if (source.kind === 'url') {
    let response: Response;
    try {
      response = await fetch(source.url);
    } catch (cause) {
      throw ioError(`${source.url}: ${cause instanceof Error ? cause.message : String(cause)}`);
    }
    if (!response.ok) {
      throw ioError(`${source.url} -> ${response.status} ${response.statusText}`);
    }
    const declared = Number(response.headers.get('content-length') ?? Number.NaN);
    // `Content-Length` is the length on the wire, not of what `fetch` decodes.
    const encoded = response.headers.get('content-encoding') !== null;
    length = Number.isFinite(declared) && !encoded ? declared : null;
    body = response.body ?? blobStream(await response.arrayBuffer());
  } else if (source.kind === 'file') {
    body = source.file.stream();
    length = source.file.size;
  } else {
    body = blobStream(source.bytes);
    length = source.bytes.byteLength;
  }
  if (!name.toLowerCase().endsWith('.gz')) return { stream: body, length };
  const reader = body.getReader();
  const first = await reader.read();
  const head: Uint8Array = first.value ?? new Uint8Array(0);
  const rest = new ReadableStream<Uint8Array>({
    start(controller) {
      if (head.byteLength > 0) controller.enqueue(head);
      if (first.done) controller.close();
    },
    async pull(controller) {
      const step = await reader.read();
      if (step.done) controller.close();
      else controller.enqueue(step.value);
    },
    cancel(reason) {
      void reader.cancel(reason);
    },
  });
  if (!(head.byteLength >= 2 && head[0] === 0x1f && head[1] === 0x8b)) {
    return { stream: rest, length };
  }
  const gunzip = new DecompressionStream('gzip') as unknown as ReadableWritablePair<
    Uint8Array,
    Uint8Array
  >;
  return { stream: rest.pipeThrough(gunzip), length: null };
}

/** `framed`: a series over `limit` may come back frame by frame (§9.2); only volumes ask. */
type ReadOpts = { inflate?: boolean; limit?: number; framed?: boolean };

async function fetchBytes(
  url: string,
  onProgress?: ReadProgress,
  opts: ReadOpts = {}
): Promise<Uint8Array | FramedBytes> {
  let response: Response;
  try {
    response = await fetch(url);
  } catch (cause) {
    throw ioError(`${url}: ${cause instanceof Error ? cause.message : String(cause)}`);
  }
  if (!response.ok) throw ioError(`${url} -> ${response.status} ${response.statusText}`);
  const length = Number(response.headers.get('content-length') ?? 0);
  const body = response.body;
  if (body === null) {
    const buffer = await response.arrayBuffer();
    return new Uint8Array(buffer);
  }
  return readStream(urlName(url), body, Number.isFinite(length) ? length : 0, onProgress, opts);
}

function urlName(url: string): string {
  const path = url.replace(/[?#].*$/, '');
  const last = path.slice(path.lastIndexOf('/') + 1);
  try {
    return decodeURIComponent(last);
  } catch {
    return last;
  }
}

/** A §6.5 `io` error, thrown from the worker's own IO rather than from wasm. */
export function ioError(message: string): Error & { code: 'io' } {
  return Object.assign(new Error(message), { code: 'io' as const });
}

async function fileBytes(
  file: File,
  onProgress?: ReadProgress,
  opts: ReadOpts = {}
): Promise<Uint8Array | FramedBytes> {
  return readStream(file.name, file.stream(), file.size, onProgress, opts);
}

/**
 * One role-keyed sidecar's bytes, or `undefined`.
 *
 * **A sidecar that will not read is a missing sidecar, not a failed load.** §6.5.1 makes them
 * optional and role-keyed, and everything downstream already has an answer for absent: a mesh with
 * no `.msh.opt` gets §7.6's deterministic palette, a label volume with no LUT gets `Label <id>`.
 * The path they arrive by is a *guess* in both hosts that produce one — the app's
 * `lib/sidecars.ts` derives candidates from the dataset's name, and `Engine.load` re-derives a
 * saved `SidecarRef` against wherever the dataset relocated to — so a 404 here means "not beside
 * this copy of the file", which is exactly the case the fallbacks exist for. Failing the whole
 * load instead would mean a scene whose data moved without its `.msh.opt` refuses to open at all.
 */
async function sidecar(source: LoadSource, role: 'lut' | 'opt'): Promise<Uint8Array | undefined> {
  const cars = source.sidecars;
  if (cars === undefined) return undefined;
  try {
    if (source.kind === 'url') {
      const url = (cars as { lut?: string; opt?: string })[role];
      return url === undefined ? undefined : whole(await fetchBytes(url));
    }
    if (source.kind === 'file') {
      const f = (cars as { lut?: File; opt?: File })[role];
      return f === undefined ? undefined : whole(await fileBytes(f));
    }
    const b = (cars as { lut?: ArrayBuffer; opt?: ArrayBuffer })[role];
    return b === undefined ? undefined : new Uint8Array(b);
  } catch {
    return undefined;
  }
}

/**
 * Read one `LoadSource` and its sidecars. Sidecars are keyed **by role**, never positional (§6.5.1),
 * and the worker fetches them itself — the crates never touch the filesystem (§6.4).
 */
export async function loadSource(
  source: LoadSource,
  onProgress?: ReadProgress,
  opts: { framed?: boolean } = {}
): Promise<LoadedBytes> {
  const name = sourceName(source);
  const read = (more: ReadOpts): Promise<Uint8Array | FramedBytes> => {
    const opts2: ReadOpts = { ...more, framed: opts.framed === true };
    if (source.kind === 'url') return fetchBytes(source.url, onProgress, opts2);
    if (source.kind === 'file') return fileBytes(source.file, onProgress, opts2);
    return readStream(
      source.name,
      blobStream(source.bytes),
      source.bytes.byteLength,
      onProgress,
      opts2
    );
  };
  let got: Uint8Array | FramedBytes;
  try {
    got = await read({});
  } catch (cause) {
    if (!(cause instanceof TrailingGzipData)) throw cause;
    // Several gzip members, or padding after one: wasm inflates every member and ignores trailing
    // zeros, so hand it the file undecoded.
    got = await read({ inflate: false });
  }

  const out: LoadedBytes =
    got instanceof Uint8Array
      ? { name, bytes: got }
      : { name, bytes: new Uint8Array(0), framed: got };
  const lut = await sidecar(source, 'lut');
  if (lut !== undefined) out.lut = lut;
  const opt = await sidecar(source, 'opt');
  if (opt !== undefined) out.opt = opt;
  return out;
}

/** A read that never asked for frames. */
function whole(got: Uint8Array | FramedBytes): Uint8Array {
  if (got instanceof Uint8Array) return got;
  throw new Error('a sidecar came back frame by frame');
}

/** An already-resident `ArrayBuffer` as a one-chunk stream, so every branch shares one reader. */
function blobStream(buffer: ArrayBuffer): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array(buffer));
      controller.close();
    },
  });
}
