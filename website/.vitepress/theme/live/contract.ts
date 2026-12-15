/**
 * The live scenes: the app's own engine, running in the page.
 *
 * Pages read this file only, never the engine, so everything here is plain data and the engine itself
 * stays in a chunk that is fetched when a scene starts.
 */

/** Three slices and a 3D view under one crosshair, by what is drawn over the scan. */
export type LinkedId = 'linked' | 'linked-field' | 'linked-tracts';
export type SceneId = 'field' | 'atlas' | 'tracts' | 'head' | LinkedId;

export const isLinked = (s: SceneId): s is LinkedId => s.startsWith('linked');

/** A colour bar the page draws in HTML, in the units the data is in. */
export interface ColourBar {
  label: string;
  unit: string;
  lo: number;
  hi: number;
  /** A CSS gradient, left = `lo`, right = `hi`, sampled from the engine's own colour map. */
  gradient: string;
}

/** A value the visitor can raise or lower: everything below it is hidden. */
export interface ThresholdControl {
  label: string;
  unit: string;
  min: number;
  max: number;
  step: number;
  initial: number;
  /** `[threshold, cm²]` pairs, measured on the full-resolution surface by the demo-data script. */
  coverage: [number, number][];
}

export interface SceneInfo {
  id: SceneId;
  /** One word for the switch: "Field". */
  name: string;
  /** One sentence: what the visitor is looking at. */
  caption: string;
  /** The picture shown until the engine has drawn, and for good where WebGL2 is missing. */
  poster: string;
  posterAlt: string;
  /** Whose data this is, and under which licence. */
  credit: string;
  /** What starting the scene downloads, beyond the engine. */
  bytes: number;
  bar?: ColourBar;
  threshold?: ThresholdControl;
}

/** What is under the crosshair, in words and units. */
export interface ReadOut {
  scene: SceneId;
  position: [number, number, number];
  values: { name: string; value: string }[];
}
