/**
 * The real-data meshes' census as SimNIBS reads them — `scripts/refvalues/mesh_refvalues.json`,
 * written by `simnibs_python scripts/refvalues/mesh_refvalues.py`. **Not a spec.** A spec reads its
 * expected counts here so a dataset change is one regeneration, not a hunt for literals.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export interface MeshRef {
  path: string;
  nodes: number;
  tris: number;
  tets: number;
  tri_tags: Record<string, number>;
  tet_tags: Record<string, number>;
  bbox_min: [number, number, number];
  bbox_max: [number, number, number];
}

const JSON_PATH = fileURLToPath(
  new URL('../../../../scripts/refvalues/mesh_refvalues.json', import.meta.url)
);

/** The census of the mesh at `rel` under `TETRAVOX_TESTDATA`, e.g. `m2m_ernie/ernie.msh`. */
export function meshRef(rel: string): MeshRef {
  const all = JSON.parse(readFileSync(JSON_PATH, 'utf8')) as {
    meshes: MeshRef[];
  };
  const m = all.meshes.find((x) => x.path === rel);
  if (m === undefined) throw new Error(`mesh_refvalues.json has no ${rel}`);
  return m;
}

/** Every tag of a mesh, tets then triangles, ascending within each kind. */
export function meshTags(m: MeshRef): number[] {
  const ids = (r: Record<string, number>): number[] =>
    Object.keys(r)
      .map(Number)
      .sort((a, b) => a - b);
  return [...ids(m.tet_tags), ...ids(m.tri_tags)];
}

export interface VolumeRef {
  path: string;
  dtype: string;
  max: number;
  n_unique_raw?: number;
}

/** A volume as nibabel reads it — `scripts/refvalues/nifti_refvalues.json` (`nifti_refvalues.py`). */
export function niftiRef(rel: string): VolumeRef {
  const path = fileURLToPath(
    new URL('../../../../scripts/refvalues/nifti_refvalues.json', import.meta.url)
  );
  const all = JSON.parse(readFileSync(path, 'utf8')) as { volumes: VolumeRef[] };
  const v = all.volumes.find((x) => x.path === rel);
  if (v === undefined) throw new Error(`nifti_refvalues.json has no ${rel}`);
  return v;
}
