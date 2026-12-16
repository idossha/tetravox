/**
 * The **derived** pass — everything that comes *out of* a mesh or a volume without being either:
 * `fillIn2D` cut polygons, `contoursIn2D` boundary lines, vector glyphs, isosurfaces and points.
 *
 * **Where it sits in §7.2's order, and why.** §7.2 puts points, isosurfaces and cut caps in pass 1
 * (opaque) and "contours on slices" in pass 3 (overlay) — so every item here belongs *before* the
 * chrome, and R4 says so in user terms: the mesh fill draws over the base volume and **under the
 * crosshair**. `render/renderer.ts` therefore calls this pass after `mesh` and before `overlay`.
 * That is additive — no existing entry in the sequence moves, and slice → mesh → overlay keep their
 * relative order — and it is the only placement §7.2 allows. See `docs/DECISIONS.md`, 2026-08-27.
 * The one exception is the standing solids (`runSolids`, 2026-12-16): they are drawn before the mesh
 * pass, so a translucent surface in front of an electrode covers it instead of the electrode reading
 * as standing in front of the surface.
 *
 * The pass enters a complete `gl/state.ts` block and inherits nothing from pass 2 (that is what
 * `gl/state.ts`'s header means by "a fifth and sixth pass get appended to the sequence and would
 * silently inherit whatever the fourth left enabled"), and it disables every clip distance: nothing
 * drawn here is clipped by the plane it depicts.
 *
 * What this file owns: the four programs, the shared template VAOs and the draw calls. What it does
 * **not** own: the geometry, which is `derived/store.ts`'s and arrives from a dataset worker, and
 * the request lifecycle, which is `derived/cut-source.ts`'s.
 */

import { meshView } from '../../scene/surface';
import { SurfaceDepth } from '../surface-depth';
import { VertexArray, Buffer } from '../../gl/buffer';
import { Program, ProgramVariants } from '../../gl/program';
import { GL_STATE } from '../../gl/state';
import type { GlState } from '../../gl/state';
import { collectDrawItems } from './pass';
import type { FramePass, PassContext } from './pass';
import {
  CONTOUR_FS,
  CONTOUR_VS,
  CONTOUR_STRIP_VERTICES,
  FILL2D_FS,
  FILL2D_VS,
  FILL_MODE,
  GLYPH_FS,
  GLYPH_VS,
  MESH_FS,
  MESH_VS,
  POINTS_FS,
  POINTS_VS,
  POINT_QUAD_VERTICES,
  SOLIDS_FS,
  SOLIDS_SLICE_FS,
  SOLIDS_SLICE_VS,
  SOLIDS_VS,
} from '../../shaders';
import {
  SOLID_HOUSING,
  isSolidShape,
  solidBound,
  solidHeight,
  solidSliceProfile,
} from '../../derived/electrode';
import type { SolidShape } from '../../derived/electrode';
import { buildArrow, HEAD_LEN } from '../../derived/arrow';
import { glyphPlan } from '../../derived/glyph-plan';
import { visibleTetTags } from '../../derived/tag-lut';
import { thresholdUniforms, usesField } from './mesh';
import type { DerivedStore } from '../../derived/store';
import type { Table } from '../../derived/tables';
import type { IsoDrawItem, PointsDrawItem } from '../../layers/runtime';
import { visibleIn } from '../../layers/runtime';
import { dotRadiusPxOf } from '../../overlay/point-ring';
import { isSliceView } from '../../scene/store';
import { sliceBasis, slicePlane } from '../../view/geometry';
import type { ComponentSel } from '@tetravox/protocol';
import type { MeshDataset, MeshLayer, PointsLayer, vec3, vec4 } from '../../scene/types';

/** One pane's uploaded cut, as `DerivedStore.paneCut` hands it back. */
type PaneGeom = NonNullable<ReturnType<DerivedStore['paneCut']>>;

/** §7.4's contour colour when the layer does not override it: the layer's own edge colour. */
const DEFAULT_CONTOUR_COLOR: vec4 = [0.05, 0.05, 0.06, 1];

/** What `CONTOUR_SCALAR` needs from the layer, gathered once per draw. */
interface ScalarContourUniforms {
  lut: WebGLTexture;
  lutRange: [number, number];
  threshold: [number, number];
  soft: number;
  hide: boolean;
  symmetric: boolean;
}

export class DerivedPass implements FramePass {
  readonly name = 'derived' as const;

  readonly #gl: WebGL2RenderingContext;
  readonly #state: GlState;
  readonly #fill: ProgramVariants;
  readonly #contour: ProgramVariants;
  readonly #points: ProgramVariants;
  readonly #solids: Program;
  readonly #solidsSlice: Program;
  /** `TVX_GLYPH_VOLUME` ∈ {0,1} — `GlyphSpec.origins`, a compile-time branch like every other. */
  readonly #glyph: ProgramVariants;
  readonly #iso: Program;
  readonly #isoDepth: Program;
  readonly #isoPeel: Program;
  readonly #surfaceDepth: SurfaceDepth;

  /**
   * The arrow templates, keyed by `shape` and `headProportion`.
   *
   * One shared 24-triangle template was always the §7.4 design; what changed on 2026-08-28 is that
   * there is one per *shape*, because the pass built `buildArrow(true)` unconditionally and
   * `shape: 'line'` — a documented `GlyphSpec` value since §4.4 was written — drew a head anyway.
   * A template is 24 triangles of constant data and there are a handful of distinct keys in a
   * session, so caching them is still nothing like per-element geometry (AGENTS rule 7).
   */
  readonly #arrows = new Map<string, { vao: VertexArray; buffers: Buffer[]; vertices: number }>();

  constructor(gl: WebGL2RenderingContext, state: GlState) {
    this.#gl = gl;
    this.#state = state;
    this.#fill = new ProgramVariants(gl, FILL2D_VS, FILL2D_FS);
    this.#contour = new ProgramVariants(gl, CONTOUR_VS, CONTOUR_FS);
    this.#points = new ProgramVariants(gl, POINTS_VS, POINTS_FS);
    this.#solids = new Program(gl, SOLIDS_VS, SOLIDS_FS);
    this.#solidsSlice = new Program(gl, SOLIDS_SLICE_VS, SOLIDS_SLICE_FS);
    this.#glyph = new ProgramVariants(gl, GLYPH_VS, GLYPH_FS);
    // An isosurface is a `SurfacePayload`, so it draws through the §7.4 mesh program unchanged —
    // same attribute layout, same headlight, same two-sided lighting.
    this.#iso = new Program(gl, MESH_VS, MESH_FS);
    this.#isoDepth = new Program(gl, MESH_VS, MESH_FS, { TVX_SURFACE_DEPTH: true });
    this.#isoPeel = new Program(gl, MESH_VS, MESH_FS, { TVX_SURFACE_PEEL: true });
    this.#surfaceDepth = new SurfaceDepth(gl, state);
  }

  /** The template for one `(shape, headProportion)`, built on first use and kept. */
  #arrow(withHead: boolean, headFrac: number): { vao: VertexArray; vertices: number } {
    const key = withHead ? `head:${headFrac.toFixed(3)}` : 'line';
    const have = this.#arrows.get(key);
    if (have !== undefined) return have;
    const gl = this.#gl;
    const arrow = buildArrow(withHead, headFrac);
    const vao = new VertexArray(gl);
    const ap = new Buffer(gl, gl.ARRAY_BUFFER);
    ap.set(arrow.positions);
    const an = new Buffer(gl, gl.ARRAY_BUFFER);
    an.set(arrow.normals);
    vao.attrib(0, ap, 3, gl.FLOAT);
    vao.attrib(1, an, 3, gl.FLOAT);
    VertexArray.unbind(gl);
    const entry = { vao, buffers: [ap, an], vertices: arrow.vertexCount };
    this.#arrows.set(key, entry);
    return entry;
  }

  /**
   * §7.2 pass 1 for the standing solids, called **before** the mesh pass so a translucent surface
   * blends over a solid behind it. Opaque draws, so their order among pass 1 is set by depth alone.
   * The two markers stay in {@link run}, after the translucent sheets, so a contact inside a glass
   * brain stays readable.
   */
  runSolids(ctx: PassContext): void {
    const derived = ctx.input.derived;
    if (derived === undefined || isSliceView(ctx.view)) return;
    const solids = collectDrawItems(ctx.input, ctx.view).filter(
      (d): d is PointsDrawItem => d.kind === 'points' && isSolidShape(d.layer.shape)
    );
    if (solids.length === 0) return;
    this.#state.apply(GL_STATE.opaque3d);
    this.#state.clipDistances(0);
    const gl = this.#gl;
    const { input, viewProj, eye } = ctx;
    const meshes = [...input.scene.datasets.values()].filter(
      (ds): ds is MeshDataset => ds.kind === 'mesh'
    );
    const prog = this.#solids;
    prog.use();
    prog.mat4('uViewProj', viewProj);
    prog.vec3('uEye', eye);
    prog.float('uAmbient', input.scene.lighting.ambient);
    for (const d of solids) {
      const inst = derived.store.solidInstances(d.layer, meshes);
      if (inst === null) continue;
      prog.float('uOpacity', d.layer.opacity);
      inst.vao.bind();
      gl.drawArraysInstanced(gl.TRIANGLES, 0, inst.vertexCount, inst.count);
      VertexArray.unbind(gl);
    }
  }

  run(ctx: PassContext): void {
    const derived = ctx.input.derived;
    if (derived === undefined) return;
    const store = derived.store;
    if (isSliceView(ctx.view)) {
      this.#run2D(ctx);
    } else {
      this.#run3D(ctx, store);
    }
    // Depth writes back on: `render/renderer.ts` clears the next pane's depth buffer and
    // `gl.clear(DEPTH_BUFFER_BIT)` is masked by `depthMask`.
    this.#state.apply(GL_STATE.opaque3d);
  }

  // -------------------------------------------------------------------------------------------
  // 2D panes — R4
  // -------------------------------------------------------------------------------------------

  #run2D(ctx: PassContext): void {
    // Standalone form: `render/renderer.ts` normally drives `begin2D` / `drawFill2D` / `finish2D`
    // itself so mesh fills interleave with volume slices in layer order (2026-08-29).
    this.begin2D(ctx);
    for (const layer of ctx.input.scene.layers) {
      if (meshView(layer) !== null) this.drawFill2D(ctx, layer.id);
    }
    this.finish2D(ctx);
  }

  /** The cuts of the pane being drawn, prepared by `begin2D` and consumed by the two draws below. */
  #cuts2D: { layer: MeshLayer; ds: MeshDataset; geom: PaneGeom }[] = [];
  #plane2D: { normal: [number, number, number]; offset: number } | null = null;

  /**
   * 2D pane set-up: derive the plane from the cursor, request every visible mesh layer's cut, and
   * put the pane into §7.3's blend state. Nothing is drawn yet.
   */
  begin2D(ctx: PassContext): void {
    const { view, input } = ctx;
    this.#cuts2D = [];
    this.#plane2D = null;
    const derived = input.derived;
    if (derived === undefined || !isSliceView(view)) return;
    const store = derived.store;
    const scene = input.scene;
    // §4.5: the plane is DERIVED from the cursor, never stored. One source of truth means an oblique
    // pane's cut is the same code path as a canonical one's.
    const p = slicePlane(view, scene.cursor);
    const plane = {
      normal: [p.normal[0], p.normal[1], p.normal[2]] as [number, number, number],
      offset: p.offset,
    };
    this.#plane2D = plane;

    // §7.3: 2D panes composite in layer order with depth off; a mesh cut is one more sheet in that
    // order — **interleaved** with the volume slices by `render/renderer.ts`, so a volume layer
    // above a mesh layer paints over its fill, exactly as the layer panel's order reads.
    this.#state.apply(GL_STATE.blend2d);
    this.#state.clipDistances(0);

    for (const scene_ of scene.layers) {
      const layer = meshView(scene_);
      if (layer === null) continue;
      if (!visibleIn(layer, view)) continue;
      if (!layer.fillIn2D && !layer.contoursIn2D) continue;
      const ds = scene.datasets.get(layer.datasetId);
      if (ds === undefined || ds.kind !== 'mesh') continue;
      const wantField = usesField(layer);
      const geom = store.paneCut(layer, ds, view.id, plane, {
        fields: wantField && layer.field !== undefined ? [layer.field] : undefined,
        maskId: null,
        wantEdges: layer.edges.caps,
        wantBoundary: layer.contoursIn2D,
      });
      if (geom === null) continue;
      this.#cuts2D.push({ layer, ds, geom });
    }
  }

  /** One mesh layer's cut **fill**, in its place in the layer order. */
  drawFill2D(ctx: PassContext, layerId: string): void {
    const derived = ctx.input.derived;
    if (derived === undefined) return;
    const cut = this.#cuts2D.find((c) => c.layer.id === layerId);
    if (cut === undefined) return;
    const { layer, ds, geom } = cut;
    if (!layer.fillIn2D || geom.triangleCount === 0) return;
    this.#state.apply(GL_STATE.blend2d);
    this.#state.clipDistances(0);
    this.#drawFill(ctx, derived.store, layer, ds, geom);
  }

  /**
   * Everything that sits **above** every fill and every slice: the contours (directed task 12 — a
   * line one and a half pixels wide is unreadable the moment anything is painted over it), then
   * points on the plane they intersect (§4.4: electrodes over anatomy), with a parsed view's `SL`
   * segments under them, like a montage's wires under its electrodes.
   */
  finish2D(ctx: PassContext): void {
    const { view, rect, viewProj, input } = ctx;
    const derived = input.derived;
    if (derived === undefined || !isSliceView(view) || this.#plane2D === null) return;
    const store = derived.store;
    const plane = this.#plane2D;
    this.#state.apply(GL_STATE.blend2d);
    this.#state.clipDistances(0);
    for (const { layer, ds, geom } of this.#cuts2D) {
      if (!layer.contoursIn2D || geom.contourInstances === 0) continue;
      const tinted = geom.contourColored || geom.contourScalar;
      this.#drawContours(
        viewProj,
        ds.transform,
        rect.width,
        rect.height,
        geom.contourVao,
        geom.contourInstances,
        layer.contourWidthPx * input.uiScale,
        tinted ? [1, 1, 1, layer.opacity] : contourColor(layer),
        false,
        geom.contourColored ? geom.contourPalette : null,
        geom.contourScalar && !geom.contourColored ? this.#scalarContourUniforms(ctx, layer) : null
      );
    }
    // `GlyphSpec.in2D`: the pane's own cut is the origin table, so the arrows lie on the slice.
    // After the fills and contours and under the points, like everything else that annotates a cut.
    for (const { layer, ds, geom } of this.#cuts2D) {
      if (layer.glyphs?.in2D !== true || geom.triangleCount === 0) continue;
      const origins = store.paneGlyphOrigins(layer.id, view.id);
      if (origins === null || geom.tagTable === null || geom.ownerTable === null) continue;
      this.#drawGlyphs(ctx, store, layer, ds, {
        positions: origins,
        owner: geom.ownerTable,
        tag: geom.tagTable,
        triangleCount: geom.triangleCount,
        normal: plane.normal,
      });
    }
    for (const item of collectDrawItems(input, view)) {
      if (item.kind !== 'points') continue;
      this.#drawPointLines(ctx, item.layer, store);
      if (isSolidShape(item.layer.shape)) {
        this.#drawSolids2D(ctx, item.layer, item.layer.shape, plane);
        continue;
      }
      const inst = store.pointInstances(item.layer);
      if (inst !== null) this.#drawPoints2D(ctx, item, inst, plane);
    }
    this.#cuts2D = [];
    this.#plane2D = null;
    // Depth writes back on: `render/renderer.ts` clears the next pane's depth buffer and
    // `gl.clear(DEPTH_BUFFER_BIT)` is masked by `depthMask`.
    this.#state.apply(GL_STATE.opaque3d);
  }

  #drawFill(
    ctx: PassContext,
    store: DerivedStore,
    layer: MeshLayer,
    ds: MeshDataset,
    geom: NonNullable<ReturnType<DerivedStore['paneCut']>>
  ): void {
    const gl = this.#gl;
    if (geom.tagTable === null || geom.ownerTable === null) return;
    const lut = store.tagLut(layer, ds);

    let mode: number = FILL_MODE.tag;
    let fieldTable = null;
    if (usesField(layer) && layer.field !== undefined) {
      if (layer.field.source === 'elm') {
        fieldTable = store.fieldTable(
          ds,
          'elm',
          layer.field.name,
          layer.field.component as ComponentSel
        );
        if (fieldTable !== null) mode = FILL_MODE.elmField;
      } else if (geom.values !== null) {
        mode = FILL_MODE.nodeField;
      }
    }

    const prog = this.#fill.get({ FILL_MODE: mode });
    prog.use();
    prog.mat4('uViewProj', ctx.viewProj);
    prog.mat4('uModel', ds.transform);
    prog.float('uOpacity', layer.opacity);
    prog.int('uTableW', geom.tagTable.width);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, geom.tagTable.texture);
    prog.int('uTagTex', 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, lut.table.texture);
    prog.int('uTagLut', 1);
    prog.int('uTagLutW', lut.table.width);
    prog.int('uTagLutN', lut.count);

    if (mode !== FILL_MODE.tag) {
      const baked = ctx.input.store.lut(layer.scale, layer.colormap, layer.colormapNegative);
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, baked.texture);
      prog.int('uLut', 2);
      prog.vec2('uLutRange', [baked.lo, baked.hi]);
      if (mode === FILL_MODE.elmField && fieldTable !== null) {
        gl.activeTexture(gl.TEXTURE3);
        gl.bindTexture(gl.TEXTURE_2D, geom.ownerTable.texture);
        prog.int('uOwnerTex', 3);
        gl.activeTexture(gl.TEXTURE4);
        gl.bindTexture(gl.TEXTURE_2D, fieldTable.texture);
        prog.int('uFieldTex', 4);
        prog.int('uFieldW', fieldTable.width);
      }
    }

    geom.vao.bind();
    gl.drawArrays(gl.TRIANGLES, 0, geom.vertexCount);
    VertexArray.unbind(gl);
  }

  /** Share the surface LUT and hide gate with its scalar outline. */
  #scalarContourUniforms(ctx: PassContext, layer: MeshLayer): ScalarContourUniforms {
    const lut = ctx.input.store.lut(layer.scale, layer.colormap, layer.colormapNegative);
    const t = layer.threshold;
    const u = thresholdUniforms(t, layer.scale);
    return {
      lut: lut.texture,
      lutRange: [lut.lo, lut.hi === lut.lo ? lut.lo + 1 : lut.hi],
      threshold: [u.lo, u.hi],
      soft: u.soft,
      hide: t.mode === 'hide' && (Number.isFinite(t.lo) || Number.isFinite(t.hi)),
      symmetric: t.symmetric,
    };
  }

  /**
   * One instanced draw of the shared 4-vertex strip, once per segment.
   *
   * `widthPx` is in **render-target** pixels (§7.0.5), so the caller has already multiplied by the
   * DPR/SSAA factor; the shader turns it into a clip-space offset with the pane's own viewport, so
   * the drawn width is the same number of pixels at every zoom. That is the §11 obligation this
   * carries, and it is why this is not `LINES` + `lineWidth` (`ALIASED_LINE_WIDTH_RANGE` is `[1,1]`).
   */
  #drawContours(
    viewProj: Float32Array,
    model: Float32Array,
    widthPxViewport: number,
    heightPxViewport: number,
    vao: VertexArray,
    instances: number,
    widthPx: number,
    color: vec4,
    perSegmentColors = false,
    labelPalette: Table | null = null,
    scalar: ScalarContourUniforms | null = null
  ): void {
    const gl = this.#gl;
    // §4.4's `lineColors` (2026-08-30). `false` — every mesh contour, and every points layer that
    // does not colour its shafts — compiles `#define CONTOUR_COLORS 0`, whose output is the shader
    // that captured every existing golden.
    const prog = this.#contour.get({
      CONTOUR_COLORS: perSegmentColors ? 1 : 0,
      CONTOUR_LABELS: labelPalette !== null ? 1 : 0,
      CONTOUR_SCALAR: scalar !== null && labelPalette === null ? 1 : 0,
    });
    prog.use();
    prog.mat4('uViewProj', viewProj);
    prog.mat4('uModel', model);
    prog.vec2('uViewport', [widthPxViewport, heightPxViewport]);
    prog.float('uWidthPx', Math.max(1, widthPx));
    prog.float('uCapPx', Math.max(1, widthPx) * 0.5);
    prog.vec4('uColor', color);
    if (labelPalette !== null) {
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, labelPalette.texture);
      prog.int('uLabelPalette', 0);
      prog.int('uPaletteWidth', labelPalette.width);
    } else if (scalar !== null) {
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, scalar.lut);
      prog.int('uLut', 0);
      prog.vec2('uLutRange', scalar.lutRange);
      prog.vec2('uThreshold', scalar.threshold);
      prog.float('uThreshSoft', scalar.soft);
      prog.int('uThresholdMode', scalar.hide ? 1 : 0);
      prog.int('uSymmetric', scalar.symmetric ? 1 : 0);
    }
    vao.bind();
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, CONTOUR_STRIP_VERTICES, instances);
    VertexArray.unbind(gl);
  }

  /**
   * A points layer's `SL` segments (task 6), through the contour program.
   *
   * The same screen-space quad expansion the 2D contours use, so the segments keep a **constant
   * screen width** at every zoom — `gl.lineWidth()` is a no-op (§7.0.6). They are drawn with the
   * layer's model matrix set to identity because a parsed view's coordinates are already world mm
   * (§6.2) and a points layer has no dataset transform of its own.
   */
  #drawPointLines(ctx: PassContext, layer: PointsLayer, store: DerivedStore): void {
    const seg = store.lineSegments(layer);
    if (seg === null) return;
    const color = layer.lineColor ?? layer.color;
    // With per-segment colours the uniform becomes a tint that carries the layer's opacity and
    // nothing else, so `vColor * uColor` fades exactly as the single-colour branch does (§4.4).
    const uColor: vec4 = seg.colors
      ? [1, 1, 1, layer.opacity]
      : [color[0], color[1], color[2], color[3] * layer.opacity];
    this.#drawContours(
      ctx.viewProj,
      IDENTITY,
      ctx.rect.width,
      ctx.rect.height,
      seg.vao,
      seg.count,
      (layer.lineWidthPx ?? 2) * ctx.input.uiScale,
      uColor,
      seg.colors
    );
  }

  /** A standing solid's cut by the pane's plane (§7.2), at the seat and axis the 3D pane draws. */
  #drawSolids2D(
    ctx: PassContext,
    layer: PointsLayer,
    shape: SolidShape,
    plane: { normal: [number, number, number]; offset: number }
  ): void {
    const gl = this.#gl;
    const { view, input } = ctx;
    const derived = input.derived;
    if (!isSliceView(view) || derived === undefined) return;
    const meshes = [...input.scene.datasets.values()].filter(
      (ds): ds is MeshDataset => ds.kind === 'mesh'
    );
    const inst = derived.store.solidSliceInstances(layer, meshes);
    if (inst === null) return;
    const basis = sliceBasis(view, input.scene.radiological);
    const profile = solidSliceProfile(shape);
    const prog = this.#solidsSlice;
    prog.use();
    prog.mat4('uViewProj', ctx.viewProj);
    prog.vec3('uRight', basis.right);
    prog.vec3('uUp', basis.up);
    prog.vec3('uNormal', plane.normal);
    prog.float('uPlaneOffset', plane.offset);
    prog.float('uHalfHeight', solidHeight(shape) / 2);
    prog.float('uBound', solidBound(shape));
    prog.float('uGhostAlpha', Math.min(1, Math.max(0, layer.offPlaneOpacity ?? 0)));
    prog.float('uEdgeMm', view.camera.mmPerPx * input.uiScale);
    prog.float('uOpacity', layer.opacity);
    gl.uniform2fv(prog.loc('uProfile[0]'), profile.nodes);
    prog.int('uNodes', profile.count);
    prog.float('uHousingBelow', SOLID_HOUSING[shape].below);
    prog.float('uHousingOutside', SOLID_HOUSING[shape].outside);
    inst.vao.bind();
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, POINT_QUAD_VERTICES, inst.count);
    VertexArray.unbind(gl);
  }

  #drawPoints2D(
    ctx: PassContext,
    item: PointsDrawItem,
    inst: { vao: VertexArray; count: number },
    plane: { normal: [number, number, number]; offset: number }
  ): void {
    const gl = this.#gl;
    const { view, input } = ctx;
    if (!isSliceView(view)) return;
    const basis = sliceBasis(view, input.scene.radiological);
    const prog = this.#points.get({ POINTS_2D: 1 });
    prog.use();
    prog.mat4('uViewProj', ctx.viewProj);
    prog.vec3('uRight', basis.right);
    prog.vec3('uUp', basis.up);
    prog.vec3('uNormal', plane.normal);
    prog.float('uPlaneOffset', plane.offset);
    prog.float('uMmPerPx', view.camera.mmPerPx);
    // §4.4's `dotRadiusPx` (2026-08-30): absent is the constant 4 CSS px this branch has always
    // drawn at. `dotRadiusPxOf` is the same function `discRadiusPx` asks, so the shader, the
    // selection ring and the CPU hit test cannot answer three different sizes.
    prog.float(
      'uDotPx',
      item.layer.shape === 'dot' ? dotRadiusPxOf(item.layer) * input.uiScale : 0
    );
    prog.float('uAmbient', input.scene.lighting.ambient);
    prog.float('uOpacity', item.layer.opacity);
    // §4.4's `offPlaneOpacity` (2026-08-30): 0 or absent is the cull this pane has always done, so
    // an unchanged layer draws unchanged pixels. Clamped because it is an alpha and a scene file is
    // user-editable text — a 3.0 here would brighten the ghosts past the on-slice discs.
    prog.float('uGhostAlpha', Math.min(1, Math.max(0, item.layer.offPlaneOpacity ?? 0)));
    inst.vao.bind();
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, POINT_QUAD_VERTICES, inst.count);
    VertexArray.unbind(gl);
  }

  // -------------------------------------------------------------------------------------------
  // 3D panes
  // -------------------------------------------------------------------------------------------

  #run3D(ctx: PassContext, store: DerivedStore): void {
    const gl = this.#gl;
    const { input, viewProj, eye, view } = ctx;
    const items = collectDrawItems(input, view);

    this.#state.apply(GL_STATE.opaque3d);
    this.#state.clipDistances(0);

    // Isosurfaces, through the mesh program. Opaque ones are §7.2 pass 1; a translucent one
    // (`opacity < 1` — the layer slider, `iso3d.opacity` or a region slider) takes the same
    // nearest-sheet two-phase blended pass a translucent mesh takes (`passes/mesh.ts`): back faces then front
    // faces, depth test on, depth writes off, so the slider is a real gradient rather than the
    // all-or-nothing an opaque-state draw made of it (2026-08-30). A surface payload carries no
    // bounds, so translucent surfaces are not sorted against each other — for the per-region
    // surfaces of one label volume, which share a bounding box, no sort would help anyway.
    const isos = items.filter((d): d is IsoDrawItem => d.kind === 'iso');
    if (isos.length > 0) {
      const drawIso = (d: IsoDrawItem, depth?: WebGLTexture, peel?: WebGLTexture): void => {
        const prog =
          peel !== undefined ? this.#isoPeel : depth === undefined ? this.#iso : this.#isoDepth;
        prog.use();
        prog.mat4('uViewProj', viewProj);
        prog.vec3('uEye', eye);
        prog.float('uAmbient', input.scene.lighting.ambient);
        prog.mat4('uModel', IDENTITY);
        if (depth !== undefined) {
          gl.activeTexture(gl.TEXTURE5);
          gl.bindTexture(gl.TEXTURE_2D, depth);
          prog.int('uSurfaceDepth', 5);
        }
        if (peel !== undefined) {
          gl.activeTexture(gl.TEXTURE6);
          gl.bindTexture(gl.TEXTURE_2D, peel);
          prog.int('uSurfacePeel', 6);
        }
        prog.vec4('uColor', d.layer.color);
        prog.float('uOpacity', d.layer.opacity);
        d.geom.vao.bind();
        if (d.geom.indexed) {
          gl.drawElements(gl.TRIANGLES, d.geom.triangleCount * 3, gl.UNSIGNED_INT, 0);
        } else {
          gl.drawArrays(gl.TRIANGLES, 0, d.geom.vertexCount);
        }
        VertexArray.unbind(gl);
      };
      const opaque = isos.filter((d) => d.layer.opacity >= 1);
      const translucent = isos.filter((d) => d.layer.opacity < 1 && d.layer.opacity > 0);
      for (const d of opaque) {
        this.#state.cull(d.layer.faceMode === 'cull' ? 'back' : 'none');
        drawIso(d);
      }
      this.#state.cull('none');
      if (translucent.length > 0) {
        // Two-sided isosurfaces use depth order, independent of winding. Cull-only surfaces
        // retain a single front-facing sheet (§7.2).
        this.#state.apply(GL_STATE.transparentBack);
        for (const d of translucent)
          if (d.layer.faceMode === 'both') {
            this.#surfaceDepth.draw(
              { ...GL_STATE.transparentBack, cull: 'none' },
              (depth, peel) => drawIso(d, depth, peel),
              true
            );
          }
        this.#state.apply(GL_STATE.transparentFront);
        for (const d of translucent) {
          this.#surfaceDepth.draw(
            { ...GL_STATE.transparentFront, cull: d.layer.faceMode === 'both' ? 'none' : 'back' },
            (depth) => drawIso(d, depth)
          );
        }
        // Depth writes back on (`gl.clear(DEPTH_BUFFER_BIT)` is masked by `depthMask`) before the
        // glyphs and points below, which are pass-1 draws.
        this.#state.apply(GL_STATE.opaque3d);
      }
    }

    // Vector glyphs — §7.4's instanced cone+shaft, opaque pass.
    for (const layer of input.scene.layers) {
      if (layer.kind !== 'mesh' || layer.glyphs === undefined) continue;
      if (!visibleIn(layer, view)) continue;
      const ds = input.scene.datasets.get(layer.datasetId);
      if (ds === undefined || ds.kind !== 'mesh') continue;
      this.#drawGlyphs(ctx, store, layer, ds);
    }

    // A parsed view's `SL` segments, under the spheres.
    for (const d of items) {
      if (d.kind === 'points') this.#drawPointLines(ctx, d.layer, store);
    }

    // Points — billboards with an analytic hemisphere (§7.4's "no new geometry from WASM"). The
    // standing solids were drawn before the mesh pass (`runSolids`).
    const markers = items.filter(
      (d): d is PointsDrawItem => d.kind === 'points' && !isSolidShape(d.layer.shape)
    );
    if (markers.length > 0) {
      const prog = this.#points.get({ POINTS_2D: 0 });
      prog.use();
      prog.mat4('uViewProj', viewProj);
      // A view-aligned billboard: right and up come out of the view matrix's rows.
      const right = normalize([viewProj[0] ?? 1, viewProj[4] ?? 0, viewProj[8] ?? 0]);
      const up = normalize([viewProj[1] ?? 0, viewProj[5] ?? 1, viewProj[9] ?? 0]);
      prog.vec3('uRight', right);
      prog.vec3('uUp', up);
      prog.vec3('uToEye', normalize(cross(right, up)));
      prog.vec3('uNormal', [0, 0, 1]);
      prog.float('uPlaneOffset', 0);
      prog.float('uMmPerPx', 1);
      // The pane in DEVICE pixels: the `dot` branch converts its pixel radius to NDC with it.
      prog.vec2('uViewportPx', [ctx.rect.width, ctx.rect.height]);
      prog.float('uAmbient', input.scene.lighting.ambient);
      for (const d of markers) {
        const inst = store.pointInstances(d.layer);
        if (inst === null) continue;
        // Per LAYER, not once for the pass: `shape` is a layer field, so a scene with a `dot`
        // electrode net over a `sphere` ROI marker draws both correctly in one pane. The number is
        // `dotRadiusPxOf(layer) · uiScale`, the same expression the 2D branch and the CPU hit test
        // use, so the picture and the click radius cannot answer two different sizes (2026-09-05).
        prog.float('uDotPx', d.layer.shape === 'dot' ? dotRadiusPxOf(d.layer) * input.uiScale : 0);
        prog.float('uOpacity', d.layer.opacity);
        inst.vao.bind();
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, POINT_QUAD_VERTICES, inst.count);
        VertexArray.unbind(gl);
      }
    }
  }

  /**
   * §7.4's glyphs, in the one of two origin sources `GlyphSpec.origins` names.
   *
   * The two paths differ only in *where the origin table comes from and how the instance indexes
   * it*; the field lookup, the arrow frame, the colouring and the draw call are one piece of code
   * because they are one feature. `'surface'` averages a de-indexed triangle and reads `ownerElm`;
   * `'volume'` reads one `meshCentroids` point and its `ownerTet`, with the stride and the visible
   * tags applied by the op instead of by the shader (§6.5.2, and `docs/DECISIONS.md`).
   */
  #drawGlyphs(
    ctx: PassContext,
    store: DerivedStore,
    layer: MeshLayer,
    ds: MeshDataset,
    /**
     * `GlyphSpec.in2D`: draw from a 2D pane's cut instead of the layer's 3D origins. The cut is a
     * de-indexed triangle set with `tag` and `ownerTet` per triangle — the surface path's exact
     * shape — and `normal` is the slice's world normal the vector is projected into.
     */
    slice?: { positions: Table; owner: Table; tag: Table; triangleCount: number; normal: vec3 }
  ): void {
    const gl = this.#gl;
    const spec = layer.glyphs;
    if (spec === undefined) return;
    const plan =
      slice === undefined
        ? glyphPlan(layer, ds, spec, store.surfaceTables(ds)?.triangleCount ?? 0)
        : glyphPlan(layer, ds, { ...spec, origins: 'surface' }, slice.triangleCount);
    const { volume, scaling } = plan;
    const stride = plan.stride;
    // A 2D pane has no clip-plane slab: the cut already is the plane.
    const slab = slice === undefined ? plan.slab : { plane: [0, 0, 1, 0] as vec4, half: 0 };
    const refMag = plan.refMag;

    // The origin table, and how many instances it is worth. `null` means "not here yet" for both —
    // the op is in flight and its `.then` will dirty the frame.
    let posTable: Table;
    let ownerTable: Table;
    let tagTable: Table | null = null;
    let count: number;
    if (slice !== undefined) {
      posTable = slice.positions;
      ownerTable = slice.owner;
      tagTable = slice.tag;
      count = Math.max(0, Math.floor((slice.triangleCount - 1) / stride) + 1);
    } else if (volume) {
      const tags = visibleTetTags(layer, ds);
      // Every tet tag hidden: an absent `tags` would mean "no filter" to the op, so do not ask.
      if (tags.length === 0) return;
      const origins = store.centroidTables(ds, stride, tags);
      if (origins === null) return;
      posTable = origins.positions;
      ownerTable = origins.owner;
      count = origins.count;
    } else {
      const surface = store.surfaceTables(ds);
      if (surface === null) return;
      posTable = surface.positions;
      ownerTable = surface.owner;
      tagTable = surface.tag;
      count = Math.max(0, Math.floor((surface.triangleCount - 1) / stride) + 1);
    }
    if (count === 0) return;

    const fx = store.fieldTable(ds, spec.field.source, spec.field.name, 0);
    const fy = store.fieldTable(ds, spec.field.source, spec.field.name, 1);
    const fz = store.fieldTable(ds, spec.field.source, spec.field.name, 2);
    if (fx === null || fy === null || fz === null) return;

    const lut = store.tagLut(layer, ds);
    // The reference magnitude is also the colour bar's top end, so an arrow at full length and an
    // arrow at the top of the ramp are the same arrow (`derived/glyph-scale.ts`).
    // The LUT is indexed by the scaling's own 0..1 position (`glyphColorT`), not by the magnitude,
    // so it is baked over the unit interval and the mapping lives in one place.
    const baked = ctx.input.store.lut(
      { kind: 'linear', lo: 0, hi: 1 },
      layer.colormap,
      layer.colormapNegative
    );

    const prog = this.#glyph.get({ TVX_GLYPH_VOLUME: volume ? 1 : 0 });
    prog.use();
    prog.mat4('uViewProj', ctx.viewProj);
    prog.mat4('uModel', ds.transform);
    prog.vec3('uEye', ctx.eye);
    // A slice is a drawing, not a lit scene: flat colour there, so the ramp reads as the colour bar.
    prog.float('uAmbient', slice === undefined ? ctx.input.scene.lighting.ambient : 1);
    prog.vec3(
      'uProjectN',
      slice === undefined ? [0, 0, 0] : modelNormal(ds.transform, slice.normal)
    );
    prog.float('uOpacity', layer.opacity);
    prog.int('uFirst', 0);
    // The volume path's rows are already strided by the op; striding them twice would draw every
    // `stride`-th of a list that is one in `stride` already.
    prog.int('uStride', volume ? 1 : stride);
    prog.float('uLengthMm', scaling.lengthMm);
    prog.int('uScaleMode', SCALE_MODE[scaling.mode]);
    prog.float('uRefMag', refMag);
    prog.float('uLogFloor', scaling.logFloor);
    prog.vec4('uSlab', slab.plane);
    prog.float('uSlabHalf', slab.half);
    prog.vec4('uSolidColor', spec.color);
    prog.float('uColorByMagnitude', spec.colorBy === 'magnitude' ? 1 : 0);
    prog.int('uTableW', ownerTable.width);
    prog.int('uPosW', posTable.width);
    prog.int('uFieldW', fx.width);
    prog.int('uTagLutW', lut.table.width);
    prog.int('uTagLutN', lut.count);

    const bind = (unit: number, tex: WebGLTexture, name: string): void => {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      prog.int(name, unit);
    };
    bind(0, posTable.texture, 'uPosTex');
    bind(1, ownerTable.texture, 'uOwnerTex');
    if (tagTable !== null) bind(2, tagTable.texture, 'uTagTex');
    bind(3, lut.table.texture, 'uTagLut');
    bind(4, fx.texture, 'uFx');
    bind(5, fy.texture, 'uFy');
    bind(6, fz.texture, 'uFz');
    bind(7, baked.texture, 'uLut');

    const template = this.#arrow(spec.shape === 'arrow', spec.headProportion ?? HEAD_LEN);
    template.vao.bind();
    gl.drawArraysInstanced(gl.TRIANGLES, 0, template.vertices, count);
    VertexArray.unbind(gl);
  }

  dispose(): void {
    this.#fill.dispose();
    this.#contour.dispose();
    this.#points.dispose();
    this.#solids.dispose();
    this.#solidsSlice.dispose();
    this.#glyph.dispose();
    this.#iso.dispose();
    this.#isoDepth.dispose();
    this.#isoPeel.dispose();
    this.#surfaceDepth.dispose();
    for (const a of this.#arrows.values()) {
      a.vao.dispose();
      for (const b of a.buffers) b.dispose();
    }
    this.#arrows.clear();
  }
}

/** `GlyphScaling.mode` as the shader's `uScaleMode`. */
const SCALE_MODE: Record<'fixed' | 'linear' | 'sqrt' | 'log', number> = {
  fixed: 0,
  linear: 1,
  sqrt: 2,
  log: 3,
};

const IDENTITY = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

/**
 * A world-space unit normal in the dataset's **model** space: `transpose(M3) · n`, normalised — the
 * exact inverse-transpose for the rigid / uniformly scaled edits `MeshDataset.transform` carries.
 * The glyph shader projects the field (a model-space quantity) with it, so a translated or rotated
 * mesh still loses exactly its out-of-slice component.
 */
export function modelNormal(transform: Float32Array, n: vec3): vec3 {
  const m = transform;
  const x = (m[0] ?? 1) * n[0] + (m[1] ?? 0) * n[1] + (m[2] ?? 0) * n[2];
  const y = (m[4] ?? 0) * n[0] + (m[5] ?? 1) * n[1] + (m[6] ?? 0) * n[2];
  const z = (m[8] ?? 0) * n[0] + (m[9] ?? 0) * n[1] + (m[10] ?? 1) * n[2];
  return normalize([x, y, z]);
}

function normalize(v: vec3): vec3 {
  const l = Math.hypot(v[0], v[1], v[2]);
  return l > 0 ? [v[0] / l, v[1] / l, v[2] / l] : [0, 0, 1];
}

/**
 * The colour one layer's 2D contour draws in.
 *
 * `MeshLayer.contourColor` wins when it is set, which is how a **surface** gets its own palette
 * entry (§7.4, directed task 12) — a surface's outline is the only thing it draws in a 2D pane, so
 * it needs a colour of its own rather than the wireframe's. Absent, the rule is the one that was
 * always here: a tissue mesh's contours are its tag boundaries and take its edge colour, which is
 * what the user already styled its wireframe with.
 */
function contourColor(layer: MeshLayer): vec4 {
  const own = layer.contourColor;
  if (own !== undefined && own[3] > 0) return own;
  const e = layer.edgeColor;
  if (e[3] > 0) return e;
  return DEFAULT_CONTOUR_COLOR;
}

function cross(a: vec3, b: vec3): vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}
