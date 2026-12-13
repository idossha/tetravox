/**
 * §7.2.3's pick pass — pass 4, on demand.
 *
 * Target: **two single-sample `R32UI` colour attachments** (id, depth-as-uint) plus a
 * `DEPTH_COMPONENT24` renderbuffer, at the same device-pixel size as the colour target so ids are
 * 1:1 with displayed pixels. `RGBA32UI` in one attachment would carry the same two values for
 * **2×** the memory (74.6 MB vs 37.3 MB at 2880×1620 `[M2Max]`).
 *
 * Depth comes from that second colour attachment, **never** from the depth attachment: WebGL2
 * restricts `readPixels` to RGBA / RGBA_INTEGER and the implementation-defined format, and
 * `DEPTH_COMPONENT` is not a legal read format.
 *
 * Payload: `id = (layerIndex + 1) << 25 | kindBit << 24 | (gmshElementNumber & 0x00FFFFFF)`, and
 * **0 means miss** — hence the zero clear.
 *
 * **This pass must reproduce every discard of the main pass.** In Phase 1 that is §7.3's texcoord
 * discard alone; Phase 2 adds the up-to-6 clip planes (the same enable set), the threshold and label
 * discards, and the isolation `BitMask`. Otherwise double-click lands on geometry the user cannot
 * see. Each owner appends its branch here and puts the decision itself in its own layer runtime.
 */

import { Framebuffer } from '../../gl/framebuffer';
import { VertexArray } from '../../gl/buffer';
import { ProgramVariants } from '../../gl/program';
import type { ShaderDefines } from '../../gl/program';
import { GL_STATE } from '../../gl/state';
import type { GlState } from '../../gl/state';
import { activeClipPlanes, capDraws, clipVariant, culls, packClipPlanes } from './mesh';
import { collectDrawItems, collectPickItems } from './pass';
import type { DrawInput, Pass, PassContext } from './pass';
import { bindSliceSampling } from './slice';
import { slabApplies } from './slab';
import type { SliceQuad } from './slice';
import { MESH_PICK_VS, PICK_FS, SLICE_PICK_GATED_FS, SLICE_PICK_VS } from '../../shaders';
import { TRACTS_FS, TRACTS_VS } from '../../shaders/tracts';
import { PICK_OPACITY_MIN, pickableIn, visibleIn } from '../../layers/runtime';
import type { IsoDrawItem, RaycastDrawItem, TractsDrawItem } from '../../layers/runtime';
import { isSliceView } from '../../scene/store';
import { raycastScale } from '../raycast-math';
import { raycastPick } from '../raycast-pick';
import { bindTractUniforms, drawTractGeometry, tractDefines } from './tracts';
import { identity4, invert4, transformPoint } from '../../view/m4';
import { sliceBasis } from '../../view/geometry';
import type { mat4, SliceView, vec3, View } from '../../scene/types';
import type { ViewportRect } from '../../view/layout';
import type { PickResult } from '../../api';

/** 7 bits of layer index (127 layers), 1 bit of kind, 24 bits of element number. */
export function packId(layerIndex: number, kindBit: 0 | 1, elementId: number): number {
  return (((layerIndex + 1) << 25) | (kindBit << 24) | (elementId & 0x00ffffff)) >>> 0;
}

export function unpackId(
  id: number
): { layerIndex: number; kindBit: 0 | 1; elementId: number } | null {
  if (id === 0) return null;
  return {
    layerIndex: ((id >>> 25) & 0x7f) - 1,
    kindBit: ((id >>> 24) & 1) as 0 | 1,
    elementId: id & 0x00ffffff,
  };
}

/** §7.2.3: a 9×9 scissored read, resolved by nearest non-zero within a small radius. */
const PICK_RECT = 9;

/** One pane plus the pointer, in device pixels within the pane, origin bottom-left. */
export interface PickContext extends Omit<PassContext, 'eye'> {
  px: number;
  py: number;
  /** The shared slice quad and the half-extent to write it at — the same one the frame drew. */
  quad: SliceQuad;
  quadHalf: number;
}

export class PickPass implements Pass {
  readonly name = 'pick' as const;

  readonly #gl: WebGL2RenderingContext;
  readonly #state: GlState;
  /**
   * §7.1's variant cache, because §7.2.3 makes this pass reproduce the main pass's clip: the same
   * `TVX_CLIP_PLANES` / `TVX_CLIP_DISCARD` keys, plus `TVX_CAP` for a cut cap. The all-zero variant
   * is Phase 1's program, character for character.
   */
  readonly #mesh: ProgramVariants;
  /**
   * **E-SLICE (Phase 2): two variants, and the *gated* fragment shader.**
   *
   * `IS_LABEL` has to be a compile-time branch here for the same reason it is in the frame
   * (`usampler3D` vs `sampler3D`), and the program is built from `SLICE_PICK_GATED_FS`, which shares
   * its whole body with `SLICE_FS` — so §7.2.3's "the pick pass reproduces **every** discard of the
   * main pass" is structural rather than a promise. Phase 1's `SLICE_PICK_FS` reproduced only the
   * AABB discard, which was all Phase 1 drew.
   */
  readonly #slice: ProgramVariants;
  readonly #tracts: ProgramVariants;
  #fbo: Framebuffer | null = null;
  #readFormat: GLenum;
  #readType: GLenum;

  constructor(gl: WebGL2RenderingContext, state: GlState) {
    this.#gl = gl;
    this.#state = state;
    this.#mesh = new ProgramVariants(gl, MESH_PICK_VS, PICK_FS);
    this.#tracts = new ProgramVariants(gl, TRACTS_VS, TRACTS_FS);
    this.#slice = new ProgramVariants(gl, SLICE_PICK_VS, SLICE_PICK_GATED_FS);
    // §7.2.3: "read the enum, do not hardcode". The implementation-defined pair is
    // RED_INTEGER/UNSIGNED_INT on ANGLE/Metal *and* SwiftShader, but the spec-guaranteed fallback is
    // RGBA_INTEGER/UNSIGNED_INT, which also works on an R32UI target.
    this.#readFormat = gl.RED_INTEGER;
    this.#readType = gl.UNSIGNED_INT;
  }

  #ensure(width: number, height: number): Framebuffer {
    if (this.#fbo !== null && this.#fbo.width === width && this.#fbo.height === height)
      return this.#fbo;
    this.#fbo?.dispose();
    const gl = this.#gl;
    this.#fbo = new Framebuffer(gl, {
      width,
      height,
      // Integer formats support zero sample counts (§7.0.4), so `samples: 0` is mandatory here.
      colorFormats: [gl.R32UI, gl.R32UI],
      depth: true,
      samples: 0,
    });
    this.#fbo.bind();
    const probeFormat = gl.getParameter(gl.IMPLEMENTATION_COLOR_READ_FORMAT) as number;
    const probeType = gl.getParameter(gl.IMPLEMENTATION_COLOR_READ_TYPE) as number;
    if (probeFormat === gl.RED_INTEGER || probeFormat === gl.RGBA_INTEGER) {
      this.#readFormat = probeFormat;
      this.#readType = probeType;
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return this.#fbo;
  }

  /** Render the pick pass for one view and resolve the hit under the pointer. */
  run(ctx: PickContext): PickResult | null {
    const { view, rect, viewProj, input, px, py, quad, quadHalf } = ctx;
    const gl = this.#gl;
    const fbo = this.#ensure(rect.width, rect.height);
    fbo.bind();
    gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
    gl.viewport(0, 0, rect.width, rect.height);

    // The read window: a PICK_RECT box around the pointer, clamped to the pane.
    const half = (PICK_RECT - 1) / 2;
    const x0 = Math.max(0, Math.min(rect.width - PICK_RECT, Math.round(px) - half));
    const y0 = Math.max(0, Math.min(rect.height - PICK_RECT, Math.round(py) - half));

    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(x0, y0, PICK_RECT, PICK_RECT);
    // Before the clears, not after: `clearBufferfi(DEPTH_STENCIL, …)` is masked by `depthMask`, so
    // the depth clear below only happens because this block turns depth writes on.
    this.#state.apply(GL_STATE.pick);
    // 0 means miss.
    gl.clearBufferuiv(gl.COLOR, 0, new Uint32Array([0, 0, 0, 0]));
    gl.clearBufferuiv(gl.COLOR, 1, new Uint32Array([0, 0, 0, 0]));
    gl.clearBufferfi(gl.DEPTH_STENCIL, 0, 1, 0);

    for (const { item, layerIndex } of collectPickItems(input, view)) {
      if (item.kind === 'tracts') {
        this.#drawTracts(item, layerIndex, viewProj, input, rect);
      } else if (item.kind === 'mesh') {
        this.#drawMesh(item, layerIndex, viewProj, input);
        this.#drawMeshCaps(item, layerIndex, viewProj, input);
      } else if (item.kind === 'iso') {
        this.#drawIso(item, layerIndex, viewProj);
      } else this.#drawSliceQuad(item, layerIndex, view, viewProj, input, quad, quadHalf);
    }
    // The enable set is global and survives this FBO: leaving it on would clip the next frame's
    // slice quad, which draws in pass 1 before any mesh pass runs (§7.4, "reset per pass").
    this.#state.clipDistances(0);

    const ids = new Uint32Array(
      PICK_RECT * PICK_RECT * (this.#readFormat === gl.RGBA_INTEGER ? 4 : 1)
    );
    gl.readBuffer(gl.COLOR_ATTACHMENT0);
    gl.readPixels(x0, y0, PICK_RECT, PICK_RECT, this.#readFormat, this.#readType, ids);
    const depths = new Uint32Array(ids.length);
    gl.readBuffer(gl.COLOR_ATTACHMENT1);
    gl.readPixels(x0, y0, PICK_RECT, PICK_RECT, this.#readFormat, this.#readType, depths);

    gl.disable(gl.SCISSOR_TEST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);

    const stride = this.#readFormat === gl.RGBA_INTEGER ? 4 : 1;
    const cx = Math.round(px) - x0;
    const cy = Math.round(py) - y0;
    let best: { id: number; depth: number; dist: number } | null = null;
    for (let j = 0; j < PICK_RECT; j += 1) {
      for (let i = 0; i < PICK_RECT; i += 1) {
        const at = (j * PICK_RECT + i) * stride;
        const id = ids[at] ?? 0;
        if (id === 0) continue;
        const dist = Math.hypot(i - cx, j - cy);
        // "Resolve by taking the nearest non-zero id within a 3–5 px radius."
        if (dist > 5) continue;
        const depth = depths[at] ?? 0;
        if (best === null || dist < best.dist) best = { id, depth, dist };
      }
    }
    return this.#nearerRaycast(ctx, best === null ? null : this.#resolve(ctx, best));
  }

  #resolve(ctx: PickContext, best: { id: number; depth: number }): PickResult | null {
    const { rect, viewProj, input, px, py } = ctx;
    const un = unpackId(best.id);
    if (un === null) return null;
    const layer = input.scene.layers[un.layerIndex];
    if (layer === undefined) return null;

    // Unproject: `world = inverse(viewProj) · (2(px+0.5)/w − 1, 2(py+0.5)/h − 1, 2z − 1, 1)`.
    const z = new Float32Array(new Uint32Array([best.depth]).buffer)[0] ?? 0;
    const ndc: [number, number, number] = [
      (2 * (px + 0.5)) / rect.width - 1,
      (2 * (py + 0.5)) / rect.height - 1,
      2 * z - 1,
    ];
    const world = transformPoint(invert4(viewProj), ndc);

    return {
      layerId: layer.id,
      datasetId: layer.datasetId,
      elementId: un.elementId,
      // An isosurface writes `kindBit` 1, so a volume's slice quad and its own `iso3d` surface
      // tell apart under one layer index.
      elementKind:
        layer.kind === 'volume'
          ? un.kindBit === 1
            ? 'tri'
            : 'slice'
          : layer.kind === 'tracts'
            ? 'streamline'
            : layer.kind === 'iso' || un.kindBit === 0
              ? 'tri'
              : 'tet',
      world,
      depth: z,
    };
  }

  /**
   * §7.3.1's raycasts, picked on the CPU (`render/raycast-pick.ts`): a volume render answers where
   * its ray lands before the geometry hit, and its ray ends at that hit, as the picture's ends at
   * opaque depth. Nearest wins across raycast layers.
   */
  #nearerRaycast(ctx: PickContext, hit: PickResult | null): PickResult | null {
    const { view, rect, viewProj, input, px, py } = ctx;
    if (isSliceView(view)) return hit;
    const items = collectDrawItems(input, view).filter(
      (i): i is RaycastDrawItem =>
        i.kind === 'raycast' && pickableIn(i.layer) && visibleIn(i.layer, view)
    );
    if (items.length === 0) return hit;
    const inv = invert4(viewProj);
    const ndc: [number, number] = [
      (2 * (px + 0.5)) / rect.width - 1,
      (2 * (py + 0.5)) / rect.height - 1,
    ];
    const near = transformPoint(inv, [ndc[0], ndc[1], -1]);
    const far = transformPoint(inv, [ndc[0], ndc[1], 1]);
    const ray = [0, 1, 2].map((k) => (far[k] ?? 0) - (near[k] ?? 0));
    const dot = (a: readonly number[], b: readonly number[]): number =>
      (a[0] ?? 0) * (b[0] ?? 0) + (a[1] ?? 0) * (b[1] ?? 0) + (a[2] ?? 0) * (b[2] ?? 0);
    const tHit =
      hit === null
        ? 1
        : dot(
            [0, 1, 2].map((k) => (hit.world[k] ?? 0) - (near[k] ?? 0)),
            ray
          ) / dot(ray, ray);
    let best: { item: RaycastDrawItem; world: vec3; t: number } | null = null;
    for (const item of items) {
      const { layer, ds, gpu } = item;
      const lut = input.store.lut(raycastScale(layer), layer.colormap, layer.colormapNegative);
      const linear = layer.interpolation === 'linear' && !gpu.integer && gpu.filterable;
      const r = raycastPick(
        { layer, ds, linear, lut },
        inv,
        ndc,
        best?.t ?? tHit,
        PICK_OPACITY_MIN / layer.opacity
      );
      if (r !== null && (best === null || r.t < best.t)) best = { item, ...r };
    }
    if (best === null) return hit;
    return {
      layerId: best.item.layer.id,
      datasetId: best.item.ds.id,
      elementId: 0,
      elementKind: 'volume',
      world: best.world,
      depth: transformPoint(viewProj, best.world)[2] * 0.5 + 0.5,
    };
  }

  /** §7.4.1: the same uniforms as the frame's draw, so a threshold or a filter discards here too. */
  #drawTracts(
    item: TractsDrawItem,
    layerIndex: number,
    viewProj: mat4,
    input: DrawInput,
    rect: ViewportRect
  ): void {
    const gl = this.#gl;
    const prog = this.#tracts.get(tractDefines(item, 1, 0));
    prog.use();
    bindTractUniforms(gl, prog, item, input, viewProj);
    const loc = prog.loc('uLayerBits');
    if (loc !== null) gl.uniform1ui(loc, packId(layerIndex, 0, 0) >>> 0);
    this.#state.cull('none');
    drawTractGeometry(gl, prog, item, rect, input.uiScale);
  }

  /**
   * De-indexed mesh geometry. The element id is a `texelFetch` at `gl_VertexID / 3` against the
   * per-triangle `ownerElm` table — WebGL2 has no `gl_PrimitiveID` (verified compile error
   * `[M2Max]`), and a per-vertex id attribute would be a UI-thread vertex-buffer expansion, which
   * §5 rule 7 forbids.
   */
  #drawMesh(
    item: Extract<ReturnType<typeof collectPickItems>[number]['item'], { kind: 'mesh' }>,
    layerIndex: number,
    viewProj: mat4,
    input: DrawInput
  ): void {
    const gl = this.#gl;
    const { layer, ds, geom } = item;
    if (geom.ownerTexture === null) return;
    const clip = clipVariant(layer, input);
    const planes = activeClipPlanes(layer);
    const hardware = input.clipDistance === true && input.forceDiscardClip !== true;
    const prog = this.#mesh.get({ ...clip, TVX_CAP: 0 } as unknown as ShaderDefines);
    prog.use();
    prog.mat4('uViewProj', viewProj);
    prog.mat4('uModel', ds.transform);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, geom.ownerTexture);
    prog.int('uOwnerTex', 0);
    prog.int('uOwnerWidth', geom.ownerWidth);
    // §7.2.3: "the up-to-6 clip planes (same enable set)". Nothing about the pick target changes
    // that — a clipped-away triangle must not answer a double-click.
    if (planes.length > 0) {
      prog.vec4('uClipPlanes', packClipPlanes(planes));
      if (!hardware) prog.int('uClipSkip', -1);
    }
    this.#state.clipDistances(hardware ? planes.length : 0);
    // …and "face culling", which the main pass applies per layer.
    this.#state.cull(culls(layer, ds) ? 'back' : 'none');
    const bits = packId(layerIndex, 0, 0);
    const loc = prog.loc('uLayerBits');
    if (loc !== null) gl.uniform1ui(loc, bits >>> 0);
    geom.vao.bind();
    for (const range of geom.perTag) {
      const style = layer.tagStyle[range.tag];
      if (style !== undefined && !style.visible) continue;
      gl.drawArrays(gl.TRIANGLES, range.first, range.count);
    }
    VertexArray.unbind(gl);
  }

  /**
   * An isosurface, as `render/passes/derived.ts` draws it: world-space positions, no clip, culled
   * only when `faceMode` is `'cull'`. Element id 0, `kindBit` 1 (see `run`).
   */
  #drawIso(item: IsoDrawItem, layerIndex: number, viewProj: mat4): void {
    const gl = this.#gl;
    const prog = this.#mesh.get({
      TVX_CLIP_PLANES: 0,
      TVX_CLIP_DISCARD: 0,
      TVX_CAP: 0,
      TVX_NO_OWNER: 1,
    } as unknown as ShaderDefines);
    prog.use();
    prog.mat4('uViewProj', viewProj);
    prog.mat4('uModel', identity4());
    const loc = prog.loc('uLayerBits');
    if (loc !== null) gl.uniform1ui(loc, packId(layerIndex, 1, 0) >>> 0);
    this.#state.clipDistances(0);
    this.#state.cull(item.layer.faceMode === 'cull' ? 'back' : 'none');
    const { geom } = item;
    geom.vao.bind();
    if (geom.indexed) gl.drawElements(gl.TRIANGLES, geom.triangleCount * 3, gl.UNSIGNED_INT, 0);
    else gl.drawArrays(gl.TRIANGLES, 0, geom.vertexCount);
    VertexArray.unbind(gl);
  }

  /**
   * A cut cap, with §7.2.3's `kindBit` 1 — "0 for a triangle and 1 for a tet (cut caps)".
   *
   * The cap rule applies here too: plane *i*'s own cap is drawn with `CLIP_DISTANCE(i)` off (or
   * `uClipSkip = i`), or the pick target would have a hole exactly where the visible cap is and a
   * double-click on a cross-section would fall through to whatever is behind it.
   */
  #drawMeshCaps(
    item: Extract<ReturnType<typeof collectPickItems>[number]['item'], { kind: 'mesh' }>,
    layerIndex: number,
    viewProj: mat4,
    input: DrawInput
  ): void {
    if (item.caps === undefined) return;
    const gl = this.#gl;
    const clip = clipVariant(item.layer, input);
    const planes = activeClipPlanes(item.layer);
    const hardware = input.clipDistance === true && input.forceDiscardClip !== true;
    const prog = this.#mesh.get({ ...clip, TVX_CAP: 1 } as unknown as ShaderDefines);
    prog.use();
    prog.mat4('uViewProj', viewProj);
    prog.mat4('uModel', item.ds.transform);
    const bits = packId(layerIndex, 1, 0);
    const loc = prog.loc('uLayerBits');
    if (loc !== null) gl.uniform1ui(loc, bits >>> 0);
    this.#state.cull('none');
    item.caps.vao.bind();
    for (const c of capDraws({ ...item, kind: 'mesh', geom: item.geom }, [0, 0, 0])) {
      if (planes.length > 0) {
        prog.vec4('uClipPlanes', packClipPlanes(planes));
        if (!hardware) prog.int('uClipSkip', c.plane);
      }
      this.#state.clipDistances(hardware ? planes.length : 0, hardware ? c.plane : undefined);
      gl.drawArrays(gl.TRIANGLES, c.first, c.count);
    }
    VertexArray.unbind(gl);
  }

  /**
   * §7.2.3: "Volume slice quads participate (`elementKind: 'slice'`, `elementId` = plane index,
   * `kindBit` 0) — double-clicking a slice plane in the 3D view is the primary Freeview gesture."
   */
  #drawSliceQuad(
    item: Extract<ReturnType<typeof collectPickItems>[number]['item'], { kind: 'volume' }>,
    layerIndex: number,
    view: View,
    viewProj: mat4,
    input: DrawInput,
    quad: SliceQuad,
    quadHalf: number
  ): void {
    const gl = this.#gl;
    // E-SLICE (Phase 2): the quad's plane is the pane's own view in 2D and `item.plane` in a 3D
    // pane, where `showIn3D` puts every slice plane in the frame (§7.2 pass 1).
    const plane = item.plane ?? (view as SliceView);
    const basis = sliceBasis(plane, input.scene.radiological);
    quad.write(input.scene.cursor, basis.right, basis.up, quadHalf);
    // Without the GPU handles the layer runtime could not tell us what it drew, so there is nothing
    // to reproduce and the safe thing is to leave the quad unpickable rather than pick a fragment
    // the frame discarded.
    if (item.gpu === undefined) return;
    const prog = this.#slice.get({
      IS_LABEL: item.gpu.integer ? 1 : 0,
      SLAB: !item.gpu.integer && slabApplies(item.layer, item.ds),
    });
    prog.use();
    prog.mat4('uViewProj', viewProj);
    // The same threshold, `truncate` clip, palette alpha and 4-tap outline test the frame applied.
    bindSliceSampling(gl, prog, { ...item, gpu: item.gpu }, input, plane.normal);
    const planeIndex = input.scene.slices.findIndex((s) => s.id === plane.id);
    const loc = prog.loc('uId');
    if (loc !== null) gl.uniform1ui(loc, packId(layerIndex, 0, Math.max(0, planeIndex)) >>> 0);
    quad.vao.bind();
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    VertexArray.unbind(gl);
  }

  dispose(): void {
    this.#tracts.dispose();
    this.#mesh.dispose();
    this.#slice.dispose();
    this.#fbo?.dispose();
    this.#fbo = null;
  }
}

/** Unused by the pick pass itself; kept so `ViewportRect` stays a named import for the context. */
export type { ViewportRect };
