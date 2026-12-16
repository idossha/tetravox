/**
 * The engine side of a live scene. Loaded with a dynamic import, together with the engine, so neither
 * reaches the page's main chunk.
 */
import { create } from '@tetravox/engine';
import type {
  Dataset,
  DatasetSource,
  Engine,
  Layer,
  LabelTable,
  MeshDataset,
  ProbeResult,
  VolumeDataset,
  vec3,
  quat,
} from '@tetravox/engine';
import { isLinked, type LinkedId, type ReadOut, type SceneId } from './contract';
import { FIBRE_MM, FIELD_BAR, FIELD_THRESHOLD, VOLUME_BAR } from './scenes';

/** The 3D scenes are framed for this width:height; a narrower pane widens the field of view. */
export const ASPECT_3D = 6 / 5;
export const ASPECT_LINKED = 16 / 13;

type Files = 'cortex' | 'head' | 'tracts' | 't1' | 'labels' | 'fieldVolume' | 'fibres';
const FILES: Record<Files, string> = {
  cortex: 'cortex.gii',
  head: 'head.gii',
  tracts: 'tracts.trx',
  t1: 't1.nii.gz',
  labels: 'labels.nii.gz',
  fieldVolume: 'field.nii.gz',
  fibres: 'fibres.trx',
};

interface Pose {
  az: number;
  el: number;
  distance: number;
  target: vec3;
  fov: number;
}

/** The per-streamline field that marks the fibres near the crosshair. */
const NEAR = 'near';

const GREY: [number, number, number, number] = [0.8, 0.78, 0.75, 1];
const CORTEX_POSE: Pose = { az: 58, el: 14, distance: 315, target: [0, 22, 25], fov: 30 };
export const POSES: Record<SceneId, Pose> = {
  field: CORTEX_POSE,
  atlas: CORTEX_POSE,
  tracts: { az: 58, el: 14, distance: 315, target: [-6, -9, 10], fov: 30 },
  head: { az: 62, el: 32, distance: 540, target: [1, 14, -12], fov: 30 },
  linked: CORTEX_POSE,
  'linked-field': CORTEX_POSE,
  'linked-tracts': CORTEX_POSE,
};
/**
 * The montage's electrodes, where `docs/screenshots/2026-08-29/jobs/shotlib.py` (PAIR_CENTRES) has them
 * for the home story: the frontal pair blue, the temporal pair yellow. The head's own pads are too
 * thin to see.
 */
const ELECTRODES: { position: vec3; color: [number, number, number, number] }[] = [
  { position: [-34.1, 101.5, 50.0], color: [0.05, 0.45, 1, 1] },
  { position: [19.7, 111.3, 52.4], color: [0.05, 0.45, 1, 1] },
  { position: [-75.6, -40.3, -11.7], color: [1, 0.85, 0, 1] },
  { position: [-82.2, 2.9, 20.3], color: [1, 0.85, 0, 1] },
];
/**
 * The head scene's cut, the plane `website/scripts/demo/build.py` cut the shells with (CUT_NORMAL,
 * CUT_ORIGIN): the cortex is cut by the engine CORTEX_CUT_MM along it, deeper than the CSF.
 */
const CUT_NORMAL: vec3 = (() => {
  const n: vec3 = [-0.45, 0, 0.89];
  const l = Math.hypot(...n);
  return [n[0] / l, n[1] / l, n[2] / l];
})();
const CUT_ORIGIN: vec3 = [0, 10, 20];
const CORTEX_CUT_MM = 57;

/** In the left insula, where all three layers have something to say (`linkedCursor` in public/demo/stats.json). */
export const LINKED_CURSOR: vec3 = [-32.737, 28.688, 8.608];

/** What the linked slices paint: cortical regions, deep nuclei, ventricles, brain stem, cerebellum. */
const SHOWN =
  /^(ctx-|.*Cerebral-Cortex|.*Thalamus|.*Caudate|.*Putamen|.*Pallidum|.*Accumbens|.*VentralDC|.*Hippocampus|.*Amygdala|.*Ventricle|.*Inf-Lat-Vent|Brain-Stem|.*Cerebellum-Cortex)/;

const cross = (a: vec3, b: vec3): vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];

/** Camera rotation for azimuth (0 = from the front, 90 = from the left) and elevation, degrees. */
export function look(az: number, el: number): quat {
  const A = (az * Math.PI) / 180;
  const E = (el * Math.PI) / 180;
  const back: vec3 = [-Math.sin(A) * Math.cos(E), Math.cos(A) * Math.cos(E), Math.sin(E)];
  const r = cross([0, 0, 1], back);
  const l = Math.hypot(...r);
  const right: vec3 = [r[0] / l, r[1] / l, r[2] / l];
  const up = cross(back, right);
  const [m00, m10, m20] = right;
  const [m01, m11, m21] = up;
  const [m02, m12, m22] = back;
  const t = m00 + m11 + m22;
  if (t > 0) {
    const s = Math.sqrt(t + 1) * 2;
    return [(m21 - m12) / s, (m02 - m20) / s, (m10 - m01) / s, s / 4];
  }
  if (m00 > m11 && m00 > m22) {
    const s = Math.sqrt(1 + m00 - m11 - m22) * 2;
    return [s / 4, (m01 + m10) / s, (m02 + m20) / s, (m21 - m12) / s];
  }
  if (m11 > m22) {
    const s = Math.sqrt(1 + m11 - m00 - m22) * 2;
    return [(m01 + m10) / s, s / 4, (m12 + m21) / s, (m02 - m20) / s];
  }
  const s = Math.sqrt(1 + m22 - m00 - m11) * 2;
  return [(m02 + m20) / s, (m12 + m21) / s, s / 4, (m10 - m01) / s];
}

/** The inverse of {@link look}: where a camera rotation is looking from. */
function azEl(q: quat): { az: number; el: number } {
  const [x, y, z, w] = q;
  // The rotated +z axis (the camera's "back").
  const back: vec3 = [2 * (x * z + w * y), 2 * (y * z - w * x), 1 - 2 * (x * x + y * y)];
  return {
    az: (Math.atan2(-back[0], back[1]) * 180) / Math.PI,
    el: (Math.asin(Math.max(-1, Math.min(1, back[2]))) * 180) / Math.PI,
  };
}

const same = (a: vec3, b: vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < 1e-6;

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const vm = (v: number) => `${v < 0.1 ? v.toFixed(3) : v.toFixed(2)} V/m`;

/** `ctx-lh-insula` / `Left-Hippocampus` → `Left insula` / `Left hippocampus`. */
function regionName(raw: string): string | undefined {
  if (!raw || /unknown|background/i.test(raw)) return undefined;
  const ctx = /^ctx-([lr])h-(.+)$/.exec(raw);
  if (ctx) return `${ctx[1] === 'l' ? 'Left' : 'Right'} ${ctx[2].replace(/-/g, ' ')}`;
  return cap(raw.replace(/-/g, ' ').toLowerCase());
}

export interface LiveOptions {
  canvas: HTMLCanvasElement;
  dpr: number;
  /** No GPU: fibres are drawn 1 px wide, because the engine's wider lines cost it 15 times as much. */
  software?: boolean;
  base: (file: string) => string;
  onReadout: (r: ReadOut) => void;
  onFailed: (reason: string) => void;
}

export class LiveRuntime {
  readonly engine: Engine;
  #o: LiveOptions;
  #data = new Map<Files, Promise<Dataset>>();
  /** Per cortex vertex: DK40 key and TI_max, for the read-out (the probe gives a vertex index only). */
  #vertex?: Promise<{ label: Uint8Array; field: Uint16Array } | null>;
  #scene: SceneId | null = null;
  #layers: Layer[] = [];
  #fieldLayers: string[] = [];
  #t1Layer = '';
  /** The linked tractogram, read back once so a click can be answered without asking the worker. */
  #fibres?: { id: string; points: Float32Array; offsets: Uint32Array };
  /** The newest selection the engine has not drawn yet; `null` while it is up to date. */
  #unsent: Float32Array | null = null;
  #sending?: Promise<void>;
  #threshold = FIELD_THRESHOLD.initial;
  #aspect = ASPECT_3D;
  #paneAspect = ASPECT_3D;
  #anim = 0;
  #token = 0;
  #off: (() => void)[] = [];

  constructor(o: LiveOptions) {
    this.#o = o;
    this.engine = create(o.canvas, { dpr: o.dpr });
    this.#off.push(
      this.engine.on('probe', ({ world, result }) => this.#readout(world, result)),
      this.engine.on('cursor', (world) => this.#readLinked(world))
    );
    this.#off.push(
      this.engine.on('error', (e) => {
        if (e.datasetId !== undefined) o.onFailed(DATA_FAILED);
      })
    );
  }

  #url(f: Files): string {
    return this.#o.base(`/demo/${FILES[f]}`);
  }

  async #source(f: Files, lut?: string): Promise<DatasetSource> {
    const path = this.#url(f);
    if (!path.endsWith('.trx')) {
      return {
        kind: 'path',
        path,
        ...(lut ? { sidecars: { lut: this.#o.base(`/demo/${lut}`) } } : {}),
      };
    }
    // The engine opens a tractogram for its length, then again to read it; this way it downloads once.
    const r = await fetch(path);
    if (!r.ok) throw new Error(`${path}: ${r.status}`);
    return { kind: 'file', file: new File([await r.blob()], FILES[f]) };
  }

  #load(f: Files, lut?: string): Promise<Dataset> {
    let p = this.#data.get(f);
    if (p === undefined) {
      p = this.#source(f, lut).then((s) => this.engine.addDataset(s));
      this.#data.set(f, p);
      // A failed download may be retried by the next show().
      p.catch(() => this.#data.delete(f));
    }
    return p;
  }

  setTheme(background: [number, number, number], light: boolean): void {
    this.engine.setTheme({
      background: [...background, 1],
      ...(light ? { text: [0.08, 0.09, 0.11, 1], halo: [1, 1, 1, 1] } : {}),
    });
  }

  /** The 3D pane's CSS width:height, so a narrow pane can widen the field of view to keep the framing. */
  resize(paneAspect: number): void {
    this.#paneAspect = paneAspect;
    if (this.#scene !== null) this.#frame(this.#currentAzEl());
  }

  #currentAzEl(): { az: number; el: number } {
    const v = this.engine.views.find((x) => x.id === 'view3d');
    return v && 'rotation' in v.camera ? azEl(v.camera.rotation) : POSES.field;
  }

  #frame(at: { az: number; el: number }, scene: SceneId | null = this.#scene): void {
    if (scene === null) return;
    const p = POSES[scene];
    const v = this.engine.views.find((x) => x.id === 'view3d');
    if (v === undefined || !('rotation' in v.camera)) return;
    // Below the framing aspect, widen the view so the picture scales down exactly as the poster does.
    const a = this.#paneAspect;
    const k = a < this.#aspect ? this.#aspect / a : 1;
    const fov = (2 * Math.atan(Math.tan((p.fov * Math.PI) / 360) * k) * 180) / Math.PI;
    this.engine.setView('view3d', {
      camera: {
        ...v.camera,
        rotation: look(at.az, at.el),
        target: p.target,
        distance: p.distance,
        fovYDeg: fov,
      },
    });
  }

  /** Swap to a scene: the layers change, the data already downloaded stays. */
  async show(scene: SceneId): Promise<void> {
    const token = ++this.#token;
    this.stopEntrance();
    const layers = isLinked(scene) ? await this.#buildLinked(scene) : await this.#build(scene);
    if (token !== this.#token) {
      for (const l of layers) this.engine.removeLayer(l.id);
      return;
    }
    for (const l of this.#layers) this.engine.removeLayer(l.id);
    this.#layers = layers;
    const before = this.#scene;
    this.#scene = scene;
    this.#aspect = isLinked(scene) ? ASPECT_LINKED : ASPECT_3D;
    // From one linked scene to another only the layers change: the point, the zoom and the camera stay.
    if (isLinked(scene) && before !== null && isLinked(before)) {
      this.#readLinked(this.engine.scene.cursor);
      return;
    }
    const chrome = {
      cornerInfo: false,
      colorbars: false,
      orientationCube: false,
      scaleBar: false,
    };
    if (isLinked(scene)) {
      this.engine.setLayout({ kind: '2x2', cells: ['axial', 'coronal', 'sagittal', 'view3d'] });
      this.engine.setAnnotations({ ...chrome, crosshair: true, orientationLabels: true });
      this.engine.setView('view3d', { showSlicePlanes: false });
      this.engine.setCursor(LINKED_CURSOR);
      // Each slice shows the whole head with a small margin.
      for (const id of ['axial', 'coronal', 'sagittal']) {
        this.engine.frameLayer(id, this.#t1Layer);
        const v = this.engine.views.find((x) => x.id === id);
        if (v && 'mmPerPx' in v.camera) {
          this.engine.setView(id, { camera: { ...v.camera, mmPerPx: v.camera.mmPerPx * 1.06 } });
        }
      }
    } else {
      this.engine.setLayout({ kind: '3d-only', cells: ['view3d'] });
      this.engine.setAnnotations({ ...chrome, crosshair: false, orientationLabels: false });
    }
    this.#frame(POSES[scene]);
    this.setThreshold(this.#threshold);
  }

  /** How the field is drawn, on a surface or in a slice. */
  #fieldSpec(bar = FIELD_BAR) {
    return {
      colormap: 'inferno',
      scale: { kind: 'linear' as const, lo: bar.lo, hi: bar.hi },
      threshold: {
        lo: this.#threshold,
        hi: 1e9,
        symmetric: false,
        mode: 'hide' as const,
        softEdge: 0,
      },
    };
  }

  /**
   * A linked scene's layers. Everything is downloaded first and added in one go, so the layers already
   * on screen stay until the new ones can replace them.
   */
  async #buildLinked(scene: LinkedId): Promise<Layer[]> {
    const [t1, labels, cortex, over] = await Promise.all([
      this.#load('t1'),
      this.#load('labels', 'labels_LUT.txt'),
      this.#load('cortex'),
      scene === 'linked-field'
        ? this.#load('fieldVolume')
        : scene === 'linked-tracts'
          ? this.#load('fibres')
          : undefined,
    ]);
    if (scene === 'linked-tracts') {
      const id = over!.id;
      if (this.#fibres === undefined) {
        const { offsets } = await this.engine.tractStructure(id);
        const points = await this.engine.tractPoints(id, 0, offsets[offsets.length - 1]);
        this.#fibres = { id, points, offsets };
      }
      // Before the layer exists, or its first frame would draw the whole tractogram.
      this.#near(isLinked(this.#scene ?? 'field') ? this.engine.scene.cursor : LINKED_CURSOR);
      await this.#sending;
    }

    const out: Layer[] = [];
    const add = (spec: Parameters<Engine['addLayer']>[0]) => {
      const l = this.engine.addLayer({ pickable: true, ...spec });
      out.push(l);
      return l;
    };
    this.#t1Layer = add({
      datasetId: t1.id,
      kind: 'volume',
      colormap: 'gray',
      scale: { kind: 'linear', lo: 1500, hi: 24800 },
      showIn3D: false,
    }).id;

    // The atlas is in every linked scene, because it names the region; only its own scene draws it.
    const ids = (labels as VolumeDataset).labelTable?.entries ?? [];
    const regions = {
      datasetId: labels.id,
      kind: 'volume' as const,
      visibleLabels: Uint32Array.from(ids.filter((e) => SHOWN.test(e.name)).map((e) => e.id)),
      showIn3D: false,
      visible: scene === 'linked',
    };
    // A light fill keeps the folds readable under the colour; the outline is the region's own colour.
    add({ ...regions, labelMode: 'fill', opacity: 0.35 });
    if (scene === 'linked') {
      add({ ...regions, labelMode: 'outline', outlineWidthPx: this.#o.dpr, opacity: 1 });
      add({
        datasetId: cortex.id,
        kind: 'mesh',
        colorMode: 'label',
        label: {
          name: 'label',
          table: (cortex as MeshDataset).labelTables?.label as LabelTable,
          mode: 'fill',
          outlineWidthPx: 1,
        },
        contoursIn2D: false,
      });
      return out;
    }
    const brain = {
      datasetId: cortex.id,
      kind: 'mesh' as const,
      colorMode: 'solid' as const,
      solidColor: GREY,
      contoursIn2D: false,
    };
    if (scene === 'linked-field') {
      const slices = add({
        datasetId: over!.id,
        kind: 'volume',
        ...this.#fieldSpec(VOLUME_BAR),
        interpolation: 'linear',
        showIn3D: false,
      });
      add(brain);
      const surface = add({
        ...brain,
        colorMode: 'field',
        field: { source: 'node', name: 'TI_max', component: 'mag' },
        ...this.#fieldSpec(VOLUME_BAR),
        fields: { TI_max: { units: 'V/m' } },
      });
      this.#fieldLayers = [slices.id, surface.id];
    } else {
      add({
        datasetId: over!.id,
        kind: 'tracts',
        colorMode: 'direction',
        lineWidthPx: this.#o.software ? 1 : 1.6,
        slabMm: FIBRE_MM,
        keepField: NEAR,
      });
      add({ ...brain, opacity: 0.18 });
    }
    return out;
  }

  /**
   * Pick the fibres that pass within FIBRE_MM of a point: counted here, drawn by the engine as a
   * per-streamline field, which is how the app's own extensions select streamlines.
   */
  #near(at: vec3): number {
    const { points: p, offsets } = this.#fibres!;
    const keep = new Float32Array(offsets.length - 1);
    let count = 0;
    for (let s = 0; s < keep.length; s++) {
      for (let i = offsets[s] * 3; i < (offsets[s + 1] - 1) * 3; i += 3) {
        const ux = p[i + 3] - p[i];
        const uy = p[i + 4] - p[i + 1];
        const uz = p[i + 5] - p[i + 2];
        const wx = at[0] - p[i];
        const wy = at[1] - p[i + 1];
        const wz = at[2] - p[i + 2];
        const l = ux * ux + uy * uy + uz * uz;
        const t = l > 0 ? Math.min(1, Math.max(0, (wx * ux + wy * uy + wz * uz) / l)) : 0;
        const d = (wx - t * ux) ** 2 + (wy - t * uy) ** 2 + (wz - t * uz) ** 2;
        if (d <= FIBRE_MM * FIBRE_MM) {
          keep[s] = 1;
          count++;
          break;
        }
      }
    }
    this.#unsent = keep;
    this.#sending ??= this.#send().finally(() => (this.#sending = undefined));
    return count;
  }

  /** One selection at a time, always the newest: a drag asks faster than the worker answers. */
  async #send(): Promise<void> {
    while (this.#unsent !== null && this.#fibres !== undefined) {
      const values = this.#unsent;
      this.#unsent = null;
      await this.engine.setTractStreamlineField(this.#fibres.id, { name: NEAR, values });
    }
  }

  /** The linked scenes' read-out: what is at the crosshair, wherever the mouse is. */
  #readLinked(at: vec3): void {
    const scene = this.#scene;
    if (scene === null || !isLinked(scene)) return;
    const holds = (f: Files) => {
      const name = FILES[f];
      const l = this.#layers.find(
        (x) => this.engine.scene.datasets.get(x.datasetId)?.name === name
      );
      return result.rows.find((r) => r.layerId === l?.id);
    };
    const result = this.engine.probe(at);
    const values: ReadOut['values'] = [
      { name: 'Region', value: regionName(holds('labels')?.labelName ?? '') ?? 'none' },
    ];
    if (scene === 'linked-field') {
      const v = holds('fieldVolume')?.value;
      values.push({
        name: 'Field',
        value: typeof v === 'number' && v > 0 ? vm(v) : 'grey and white matter only',
      });
    }
    if (scene === 'linked-tracts' && this.#fibres !== undefined) {
      const total = this.#fibres.offsets.length - 1;
      values.push({
        name: `Fibres within ${FIBRE_MM} mm`,
        value: `${this.#near(at)} of ${total.toLocaleString('en')}`,
      });
    }
    this.#o.onReadout({ scene, position: [at[0], at[1], at[2]], values });
  }

  async #build(scene: SceneId): Promise<Layer[]> {
    const e = this.engine;
    const out: Layer[] = [];
    const add = (spec: Parameters<Engine['addLayer']>[0]) => {
      const l = e.addLayer({ pickable: true, ...spec });
      out.push(l);
      return l;
    };
    this.#fieldLayers = [];
    // Keep the half where n·p ≤ cut, as the shader keeps n'·p + w ≥ 0 with n' = −n.
    const clip =
      scene === 'head'
        ? {
            planes: [
              {
                plane: {
                  normal: [-CUT_NORMAL[0], -CUT_NORMAL[1], -CUT_NORMAL[2]] as vec3,
                  offset:
                    CORTEX_CUT_MM +
                    CUT_NORMAL[0] * CUT_ORIGIN[0] +
                    CUT_NORMAL[1] * CUT_ORIGIN[1] +
                    CUT_NORMAL[2] * CUT_ORIGIN[2],
                },
                enabled: true,
              },
            ],
            caps: false,
            capColorMode: 'inherit' as const,
          }
        : undefined;
    if (scene === 'head') {
      const h = (await this.#load('head')) as MeshDataset;
      add({
        datasetId: h.id,
        kind: 'mesh',
        colorMode: 'label',
        label: {
          name: 'label',
          table: h.labelTables?.label as LabelTable,
          mode: 'fill',
          outlineWidthPx: 1,
        },
        faceMode: 'both',
      });
      add({
        datasetId: h.id,
        kind: 'points',
        points: ELECTRODES,
        shape: 'eeg-electrode',
        radiusMm: 9,
        pickable: false,
      });
    }
    if (scene === 'field' || scene === 'atlas' || scene === 'head') {
      this.#vertex ??= this.#loadVertex();
      const ctx = (await this.#load('cortex')) as MeshDataset;
      if (scene === 'atlas') {
        const table = ctx.labelTables?.label as LabelTable;
        add({
          datasetId: ctx.id,
          kind: 'mesh',
          colorMode: 'label',
          label: { name: 'label', table, mode: 'fill', outlineWidthPx: 1 },
        });
      } else {
        add({
          datasetId: ctx.id,
          kind: 'mesh',
          colorMode: 'solid',
          solidColor: GREY,
          contoursIn2D: true,
          contourWidthPx: 1,
          contourColor: [0.86, 0.86, 0.84, 0.7],
          ...(clip ? { clip, faceMode: 'both' as const } : {}),
        });
        const f = add({
          datasetId: ctx.id,
          kind: 'mesh',
          colorMode: 'field',
          field: { source: 'node', name: 'TI_max', component: 'mag' },
          ...this.#fieldSpec(),
          fields: { TI_max: { units: 'V/m' } },
          contoursIn2D: false,
          ...(clip ? { clip, faceMode: 'both' as const } : {}),
        });
        this.#fieldLayers.push(f.id);
      }
    }
    if (scene === 'tracts') {
      const t = await this.#load('tracts');
      // Above 1 px the lines are screen-space quads, so they keep their width at every pixel ratio.
      add({
        datasetId: t.id,
        kind: 'tracts',
        colorMode: 'direction',
        lineWidthPx: this.#o.software ? 1 : 1.3,
      });
    }
    return out;
  }

  async #loadVertex(): Promise<{ label: Uint8Array; field: Uint16Array } | null> {
    try {
      const res = await fetch(this.#o.base('/demo/cortex-vertex.bin'));
      if (!res.ok || !res.body) return null;
      const buf = await new Response(
        res.body.pipeThrough(new DecompressionStream('deflate-raw'))
      ).arrayBuffer();
      const n = buf.byteLength / 3;
      return { label: new Uint8Array(buf, 0, n), field: new Uint16Array(buf.slice(n)) };
    } catch {
      return null; // the read-out loses region names, nothing else
    }
  }

  setThreshold(t: number): void {
    this.#threshold = t;
    for (const id of this.#fieldLayers) {
      this.engine.updateLayer(id, {
        threshold: { lo: t, hi: 1e9, symmetric: false, mode: 'hide', softEdge: 0 },
      });
    }
  }

  /** Arrow keys: turn the model, or in a linked scene step the slices. */
  key(k: string): boolean {
    if (this.#scene !== null && isLinked(this.#scene)) {
      const step: Record<string, [string, number]> = {
        ArrowUp: ['axial', 1],
        ArrowDown: ['axial', -1],
        ArrowLeft: ['sagittal', -1],
        ArrowRight: ['sagittal', 1],
        PageUp: ['coronal', 1],
        PageDown: ['coronal', -1],
      };
      const s = step[k];
      if (!s) return false;
      this.engine.stepCursor(s[0], s[1]);
      return true;
    }
    const d: Record<string, [number, number]> = {
      ArrowLeft: [-10, 0],
      ArrowRight: [10, 0],
      ArrowUp: [0, 8],
      ArrowDown: [0, -8],
    };
    const s = d[k];
    if (!s) return false;
    const { az, el } = this.#currentAzEl();
    this.#frame({ az: az + s[0], el: Math.max(-80, Math.min(80, el + s[1])) });
    return true;
  }

  /** The field scene's entrance: the threshold falls from the top while the camera turns into place. */
  entrance(ms = 1800): void {
    if (this.#scene !== 'field') return;
    const p = POSES.field;
    const t0 = performance.now();
    const from = FIELD_THRESHOLD.max;
    const rest = this.#threshold;
    const tick = (now: number) => {
      const u = Math.min(1, (now - t0) / ms);
      const e = 1 - Math.pow(1 - u, 3);
      this.#frame({ az: p.az - 25 * (1 - e), el: p.el });
      this.setThreshold(from + (rest - from) * e);
      this.#threshold = rest;
      this.#anim = u < 1 ? requestAnimationFrame(tick) : 0;
    };
    this.#frame({ az: p.az - 25, el: p.el });
    this.setThreshold(from);
    this.#threshold = rest;
    this.#anim = requestAnimationFrame(tick);
  }

  get animating(): boolean {
    return this.#anim !== 0;
  }

  /** Jump the entrance to its end. */
  stopEntrance(): void {
    if (this.#anim === 0) return;
    cancelAnimationFrame(this.#anim);
    this.#anim = 0;
    this.#frame(POSES[this.#scene ?? 'field']);
    this.setThreshold(this.#threshold);
  }

  /** The engine prepares a mesh for picking when it is first picked, and answers from the next click. */
  prepareClicks(): void {
    this.engine.pick('view3d', -1, -1);
  }

  /** The surface scenes' read-out. The engine also probes under the mouse; only a click is answered. */
  #readout(world: vec3, r: ProbeResult): void {
    const scene = this.#scene;
    if (scene === null || isLinked(scene) || !same(world, this.engine.scene.cursor)) return;
    void (this.#vertex ?? Promise.resolve(null)).then((vx) => {
      if (scene !== this.#scene) return;
      let gyrus: string | undefined;
      let gyrusMm = Infinity;
      let surfaceField: number | undefined;
      for (const row of r.rows) {
        const layer = this.#layers.find((l) => l.id === row.layerId);
        if (!layer) continue;
        const ds = this.engine.scene.datasets.get(layer.datasetId) as MeshDataset | undefined;
        if (row.vertex !== undefined && vx && ds?.name === FILES.cortex && gyrus === undefined) {
          const key = vx.label[row.vertex];
          const name = ds.labelTables?.label?.entries.find((e) => e.id === key)?.name;
          gyrus = name ? regionName(name) : undefined;
          surfaceField = vx.field[row.vertex] / 16384;
          const v = row.vertexWorld;
          if (v) gyrusMm = Math.hypot(v[0] - world[0], v[1] - world[1], v[2] - world[2]);
        }
      }
      // The region of the nearest vertex, when it is close enough to be the same piece of cortex: a
      // click on the scalp also finds the cortex below it, whose field is not what was clicked.
      const region = gyrusMm <= 4 ? gyrus : undefined;
      const field = region !== undefined ? surfaceField : undefined;
      const values: ReadOut['values'] = [];
      if (region) values.push({ name: 'Region', value: region });
      if (field !== undefined && field > 0 && scene !== 'atlas' && scene !== 'tracts') {
        values.push({ name: 'Field', value: vm(field) });
      }
      this.#o.onReadout({ scene, position: [world[0], world[1], world[2]], values });
    });
  }

  destroy(): void {
    this.#token++;
    if (this.#anim) cancelAnimationFrame(this.#anim);
    for (const off of this.#off) off();
    const gl = this.#o.canvas.getContext('webgl2');
    this.engine.destroy();
    // Give the context back now rather than at garbage collection: browsers cap live contexts.
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
  }
}

export const DATA_FAILED =
  'The scene’s data did not download. Check your connection and reload the page to try again.';
