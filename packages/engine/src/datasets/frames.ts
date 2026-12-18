/**
 * The raw samples of one frame of a volume, on the UI thread (§4.3, §9.2).
 *
 * An ordinary volume's `data` holds every frame, one after another. A `framed` one (a series too
 * large for one buffer, read one volume at a time) holds volume 0 there, and every other frame
 * arrives with its `volumeFrame` and is kept here, a few at a time. Every reader of samples (the
 * probe, a measurement box, sampling along streamlines, a ray pick) goes through
 * {@link frameSamples}, so none of them has to know which kind it was given.
 */

import type { TypedArray, VolumeDataset } from '../scene/types';

/** Frames kept per dataset besides volume 0: one on screen, a few stepped past. */
const KEEP = 4;

/** Keyed by the dataset's own `data`, which lives exactly as long as the dataset does. */
const frames = new WeakMap<TypedArray, Map<number, TypedArray>>();

/**
 * Keep frame `frame`'s samples for a framed dataset; the oldest kept frame goes first. Returns the
 * frames dropped, whose textures the caller drops too, so a framed series holds at most five
 * volumes on the GPU as well.
 */
export function setFrameSamples(ds: VolumeDataset, frame: number, samples: TypedArray): number[] {
  if (ds.framed !== true || frame === 0) return [];
  let kept = frames.get(ds.data);
  if (kept === undefined) {
    kept = new Map();
    frames.set(ds.data, kept);
  }
  kept.delete(frame);
  kept.set(frame, samples);
  const dropped: number[] = [];
  while (kept.size > KEEP) {
    const oldest = kept.keys().next().value as number;
    kept.delete(oldest);
    dropped.push(oldest);
  }
  return dropped;
}

/**
 * Where frame `frame` of `ds` starts: `data[base + (k·ny + j)·nx + i]` is voxel (i, j, k). `null`
 * when it is a framed dataset's frame that has not arrived yet.
 */
export function frameSamples(
  ds: VolumeDataset,
  frame: number
): { data: TypedArray; base: number } | null {
  const f = Math.min(Math.max(0, Math.trunc(frame)), Math.max(0, ds.nvols - 1));
  if (ds.framed !== true) return { data: ds.data, base: f * ds.dims[0] * ds.dims[1] * ds.dims[2] };
  if (f === 0) return { data: ds.data, base: 0 };
  const samples = frames.get(ds.data)?.get(f);
  return samples === undefined ? null : { data: samples, base: 0 };
}
