/**
 * §7.2's pass 3 — the overlay.
 *
 * Everything in it is drawn into the GL framebuffer, never into a DOM layer above it: §8 calls the
 * 2D chrome **a laterality-safety requirement, not decoration** and §11 requires it in every golden,
 * and a DOM overlay would be invisible to `readPixel` and to `screenshot()` — the same as not
 * testing it.
 *
 * **All clip distances are disabled in this pass**, or the gizmo gets clipped by the plane it
 * manipulates. Nothing enables one in Phase 1, so the reset set is empty today; Phase 2's six clip
 * planes make it load-bearing.
 *
 * The geometry comes from `src/overlay/*`, which is pure and unit-tested without a GL context. This
 * file owns only the program, the dynamic buffer and the single draw call.
 */

import { seatedForLabels, sliceStandIn, standingCentres } from '../../derived/point-seat';
import { Buffer, VertexArray } from '../../gl/buffer';
import { Program } from '../../gl/program';
import { GL_STATE } from '../../gl/state';
import type { GlState } from '../../gl/state';
import type { FramePass, PassContext } from './pass';
import { OVERLAY_FS, OVERLAY_VS } from '../../shaders';
import { glyphColorbarSpec } from '../../derived/mesh-colorbar';
import { glyphLegendLine } from '../../derived/glyph-scale';
import {
  DEFAULT_OVERLAY_THEME,
  FLOATS_PER_VERTEX,
  OverlayBuilder,
  badgeFor,
  buildChrome,
  drawColorbar,
  drawOrientationCube,
  drawScaleBar,
  overlayMetrics,
  volumeColorbarSpec,
} from '../../overlay';
import { drawPointLabels, placePointLabels, pointLabelAnchors } from '../../overlay/point-labels';
import {
  POINT_HOT_RING_WIDTH_PX,
  POINT_RING_WIDTH_PX,
  discRadiusPx,
  drawPointRing,
} from '../../overlay/point-ring';
import { drawMeasurement, onPlane } from '../../overlay/measure';
import { formatMeasurement } from '../../derived/measure';
import { drawMark } from '../../overlay/marks';
import { formatMarkArea } from '../../derived/marks';
import type { ChromeInput, EdgeLetters, OverlayTheme } from '../../overlay';
import { visibleIn } from '../../layers/runtime';
import { isSliceView, topVolume } from '../../scene/store';
import {
  edgeLetters,
  sliceBasis,
  voxelAxisAlong,
  slicePlane,
  worldToPane3D,
  worldToVoxel,
} from '../../view/geometry';
import type { DrawInput } from './pass';
import type { ViewportRect } from '../../view/layout';
import type {
  AnnotationRef,
  LayerId,
  Mark,
  mat4,
  Measurement,
  Scene,
  SliceView,
  vec3,
  vec4,
  View,
  VolumeDataset,
} from '../../scene/types';

/**
 * Directed task 9 (2026-08-28): these six colours were `const`s here. They are now
 * {@link OverlayTheme} fields, defaulted to exactly the values that used to live in this file — so
 * §11's goldens are unmoved — and overridden per theme by the embedder through `Engine.setTheme`.
 *
 * The defaults, and why the gizmo is not the crosshair's amber: three overlay items that can share a
 * pane need three colours a test can tell apart, and `pointer.spec.ts` finds the crosshair by
 * "bright in R and G, dark in B". `DEFAULT_OVERLAY_THEME` in `overlay/theme.ts` carries the values
 * and that reasoning.
 */

export class OverlayPass implements FramePass {
  readonly name = 'overlay' as const;

  readonly #gl: WebGL2RenderingContext;
  readonly #state: GlState;
  readonly #program: Program;
  readonly #buf: Buffer;
  readonly #vao: VertexArray;
  readonly #builder = new OverlayBuilder();

  constructor(gl: WebGL2RenderingContext, state: GlState) {
    this.#gl = gl;
    this.#state = state;
    this.#program = new Program(gl, OVERLAY_VS, OVERLAY_FS);
    this.#buf = new Buffer(gl, gl.ARRAY_BUFFER, gl.DYNAMIC_DRAW);
    this.#vao = new VertexArray(gl);
    const stride = FLOATS_PER_VERTEX * 4;
    this.#vao.attrib(0, this.#buf, 2, gl.FLOAT, false, stride, 0);
    this.#vao.attrib(1, this.#buf, 2, gl.FLOAT, false, stride, 8);
    this.#vao.attrib(2, this.#buf, 4, gl.FLOAT, false, stride, 16);
    VertexArray.unbind(gl);
  }

  run(ctx: PassContext): void {
    const { view, rect, viewProj, input } = ctx;
    if (!input.showChrome) return;
    const { scene } = input;
    const a = scene.annotations;
    const b = this.#builder;
    const theme: OverlayTheme = input.theme ?? DEFAULT_OVERLAY_THEME;
    b.begin(rect.width, rect.height);
    // Every label in this pass gets the theme's halo. `begin` reset it to black one line ago, so a
    // caller that assembles a `DrawInput` without a theme keeps the Phase-1 behaviour exactly.
    b.setHalo(theme.halo);

    let letters: EdgeLetters | undefined;
    let crosshair: { x: number; y: number } | null = null;
    let crosshair3d: { x: number; y: number } | null = null;
    let gizmo: ChromeInput['gizmo'] = null;
    const cornerLines: string[] = [];

    if (isSliceView(view)) {
      const basis = sliceBasis(view, scene.radiological);
      if (a.orientationLabels) letters = edgeLetters(basis);
      if (a.crosshair) {
        // The cursor is the plane's origin, so its pane position is the pan offset alone.
        const cx = rect.width / 2 - view.camera.center[0] / view.camera.mmPerPx;
        const cy = rect.height / 2 - view.camera.center[1] / view.camera.mmPerPx;
        crosshair = { x: cx, y: cy };
      }
      if (a.cornerInfo)
        cornerLines.push(...sliceCornerLines(view, scene, input.viewFit?.get(view.id)));
      // `GlyphSpec.in2D`: the same key as the 3D pane's, marked IN-PLANE, because a length that
      // encodes a number needs its key on the picture it is drawn on.
      cornerLines.push(...glyphLegendLines(input, view, true));
    } else {
      // A 3D pane's letters come from the camera basis — which anatomical direction is screen-right
      // and screen-up. Same derivation, same safety property, no hardcoding.
      if (a.orientationLabels) {
        const right: vec3 = [viewProj[0] ?? 1, viewProj[4] ?? 0, viewProj[8] ?? 0];
        const up: vec3 = [viewProj[1] ?? 0, viewProj[5] ?? 1, viewProj[9] ?? 0];
        letters = edgeLetters({ right, up, normal: [0, 0, 1] });
      }
      if (a.cornerInfo) {
        cornerLines.push('3D');
        // §8's glyph legend: "arrow length ~ log10|E|, 1 mm = …". A length encodes a number, and a
        // length with no key on the picture is the one annotation §8 calls a safety item rather
        // than decoration — the reader cannot otherwise tell a 6 mm arrow from a 6 V/m one.
        cornerLines.push(...glyphLegendLines(input, view));
      }
      // R1: "the 3D crosshair moves". The cursor projected through the pane's own view-projection,
      // in the pane's pixels, with a bottom-left origin like every other overlay item.
      if (a.crosshair) {
        const p = worldToPane3D(viewProj, rect, scene.cursor);
        // Pane-spanning rules from an off-pane cursor would mark a place it is not.
        if (p !== null && p[0] >= 0 && p[0] < rect.width && p[1] >= 0 && p[1] < rect.height)
          crosshair3d = { x: p[0], y: rect.height - 1 - p[1] };
      }
      // §7.5's oblique affordances: the gizmo is a 3D-pane item, and §7.2 draws it in this pass with
      // **all clip distances disabled** — the reset three lines below — or it would be clipped by
      // the very plane it manipulates.
      if (input.gizmo != null) {
        gizmo = {
          spec: input.gizmo,
          viewProj,
          colors: { ring: theme.gizmo, hot: theme.gizmoHot },
        };
      }
    }

    buildChrome(b, {
      widthPx: rect.width,
      heightPx: rect.height,
      uiScale: input.uiScale,
      letters,
      cornerLines: a.cornerInfo ? cornerLines : undefined,
      // §8: on every pane, unless the host marks sides itself; a thumbnail is not a pane (2026-12-12).
      badge:
        input.thumbnail === true || !a.conventionBadge ? undefined : badgeFor(scene.radiological),
      crosshair,
      crosshair3d,
      gizmo,
      crosshairColor: theme.crosshair,
      textColor: theme.text,
      activeBorder:
        input.activeViewId === view.id && input.activeViewId !== null
          ? theme.activeBorder
          : undefined,
    });

    // Appended by E-SLICE (Phase 2): §8's colour bars, one per visible scalar layer. They go in
    // after `buildChrome` and before the draw, which is the slot `overlay/chrome.ts` reserves for
    // them — between the chrome and the active-pane border.
    if (a.colorbars) drawColorbars(b, view, rect, input, theme.text);

    // Directed task 10 (2026-08-28): the two items §4.5 names and §7.2 lists in this pass. Both go in
    // the pane's **bottom-right** corner, which nothing else claims, and they can never collide — a
    // cube is a 3D-pane item and a scale bar a 2D one.
    //
    // The scale bar is what makes a saved 2D picture dimensionally honest (`ZOOM 1.42X` is a ratio to
    // a fit the reader never saw); the cube is what says which way the head faces once the camera has
    // left a preset, which the 3D pane's edge letters do not.
    const m = overlayMetrics(rect.width, rect.height, input.uiScale);
    if (isSliceView(view)) {
      if (a.scaleBar) drawScaleBar(b, m, view.camera.mmPerPx, theme.text, theme.halo);
    } else if (a.orientationCube) {
      drawOrientationCube(b, m, view.camera.rotation, { text: theme.text, halo: theme.halo });
    }

    // Appended for parsed Gmsh views (task 6): a points layer's 3D text labels. They go after the
    // colour bars and before the draw, in the same reserved slot, and they are pass-3 items for
    // the reason every other string here is — a DOM overlay is invisible to `readPixel` and to
    // `screenshot()`, which is the same as not testing it (§11).
    drawPointLabelsFor(b, view, rect, viewProj, input);

    // A thumbnail shows its layer and nothing a user placed (2026-12-12).
    if (input.thumbnail !== true) {
      // Appended (shared-file rule) for directed task 11: §7.5's measurements, in every pane that
      // contains their points. After the labels and before the draw, in the same reserved slot.
      drawMeasurements(b, view, rect, viewProj, input, theme);

      // Appended (shared-file rule) for §13's point editing (2026-08-30): the selection and hover
      // rings. Last of the pass-3 items, deliberately — a ring says which contact a tool is about,
      // and it has to be readable over the contact's own label as well as over its disc.
      drawPointRings(b, view, rect, viewProj, input, theme.select);

      // Appended (shared-file rule) 2026-12-12: §7.5's marks, on the measurements' pane rule.
      drawMarks(b, view, rect, viewProj, input, theme);
    }

    if (b.vertexCount === 0) return;
    const gl = this.#gl;
    // §7.2 pass 3: all clip distances disabled, no depth.
    this.#state.apply(GL_STATE.blend2d);
    this.#state.clipDistances(0);
    this.#buf.update(b.build());
    this.#program.use();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, input.store.fontAtlas());
    this.#program.int('uAtlas', 0);
    this.#vao.bind();
    gl.drawArrays(gl.TRIANGLES, 0, b.vertexCount);
    VertexArray.unbind(gl);
  }

  dispose(): void {
    this.#program.dispose();
    this.#buf.dispose();
    this.#vao.dispose();
  }
}

/**
 * A points layer's 3D text labels (`overlay/point-labels.ts`), in every pane that shows the layer.
 *
 * **A 2D pane draws only the labels within one slice step of its plane**, which is what §4.4 means
 * by electrodes appearing on a slice: a whole 187-electrode net projected onto one axial slice
 * would be an unreadable smear of names belonging to slices 80 mm away. The slab is
 * `max(radiusMm, 1 mm)` — the point's own radius, so a marker that is drawn always has its name
 * next to it, and never less than a millimetre so a zero-radius layer still labels something.
 *
 * The lift is the point's radius converted to pixels in a 2D pane (where mm→px is `mmPerPx`) and a
 * fixed few pixels in a 3D one, so the text clears the sphere instead of sitting inside it.
 */
function drawPointLabelsFor(
  b: OverlayBuilder,
  view: View,
  rect: ViewportRect,
  viewProj: mat4,
  input: DrawInput
): void {
  const m = overlayMetrics(rect.width, rect.height, input.uiScale);
  for (const found of input.scene.layers) {
    if (found.kind !== 'points' || !visibleIn(found, view)) continue;
    if (found.showLabels !== true) continue;
    // §4.4's `labelSource` (2026-08-30). Absent — and every layer that predates the field — resolves
    // to `layer.labels` verbatim, so this pane draws exactly what it drew before.
    // A standing solid's name moves with it to where it stands (§7.2); in 2D to its middle, so the
    // slab and the lift are the drawn solid's.
    const seat = input.derived?.store.seatOf(found) ?? null;
    const layer = seat !== null && isSliceView(view) ? sliceStandIn(found, seat) : found;
    const labels = pointLabelAnchors(
      seat !== null && !isSliceView(view) ? seatedForLabels(layer, seat) : layer
    );
    if (labels.length === 0) continue;

    const slabMm = Math.max(layer.radiusMm, 1);
    const place = isSliceView(view)
      ? {
          width: rect.width,
          height: rect.height,
          slab: { ...slicePlane(view, input.scene.cursor), slabMm },
          // No `uiScale`: `camera.mmPerPx` is millimetres per **device** pixel, so this is already
          // in the render target's pixels (`overlay/point-ring.ts`'s units note). The 3D branch's
          // `6 * m.scale` is the other convention — six CSS pixels, scaled — and both are right.
          liftPx: layer.radiusMm / view.camera.mmPerPx,
        }
      : { width: rect.width, height: rect.height, liftPx: 6 * m.scale };

    // The layer's colour is the fallback and the layer's opacity is the fade; a label that carries
    // its own colour (§4.4's `labelColorSource: 'points'`, 2026-08-30) takes the same fade, which
    // is why the two are handed over separately instead of pre-multiplied here.
    const color = layer.labelColor ?? layer.color;
    drawPointLabels(
      b,
      m,
      placePointLabels(labels, viewProj, place),
      layer.labelScale ?? 1,
      color,
      layer.opacity
    );
  }
}

/**
 * §13's selection and hover rings, in whichever pane actually draws the point they are about.
 *
 * Two rules, both of them about not lying:
 *
 * * **The ring is where the disc is.** Its radius comes from `discRadiusPx`, which restates the
 *   vertex shader's rule — sphere ∩ plane, the `dot` branch's constant pixels, and the ghost's full
 *   radius — and returns `null` for a point this pane culls. A ring drawn around a point the pane
 *   does not show would claim the tool has selected something the user cannot see.
 * * **A stale highlight draws nothing.** An index past the end of `points`, or a layer id that is
 *   not a visible points layer in this pane, is silently skipped rather than clamped: a ring around
 *   the wrong contact is worse than no ring at all, and after a delete the two are one array
 *   replacement apart.
 *
 * In a 3D pane the disc is a view-aligned billboard of radius `radiusMm`, so the ring's radius is
 * measured the same way the billboard is built: project the centre, project the centre offset along
 * the camera's right vector by `radiusMm`, and take the distance between them. That is exact for
 * the orthographic 3D camera and correct to the point's own depth for any other.
 *
 * The hover ring is the thinner of the two and is dropped when it names the selected point, so the
 * user sees one ring and not two concentric ones.
 */
function drawPointRings(
  b: OverlayBuilder,
  view: View,
  rect: ViewportRect,
  viewProj: mat4,
  input: DrawInput,
  color: vec4
): void {
  const sel = input.pointSelection ?? null;
  const hot = input.pointHot ?? null;
  if (sel === null && hot === null) return;
  const m = overlayMetrics(rect.width, rect.height, input.uiScale);
  const slice = isSliceView(view) ? slicePlane(view, input.scene.cursor) : null;

  const ringFor = (target: { layerId: LayerId; index: number }, widthPx: number): void => {
    const found = input.scene.layers.find((l) => l.id === target.layerId);
    if (found === undefined || found.kind !== 'points' || !visibleIn(found, view)) return;
    // A standing solid's ring is round the middle of what is drawn (§7.2), in 2D its bounding cut.
    const seat = input.derived?.store.seatOf(found) ?? null;
    const layer = seat !== null && slice !== null ? sliceStandIn(found, seat) : found;
    const point = (layer.points ?? [])[target.index];
    if (point === undefined) return;
    const at =
      seat !== null && slice === null
        ? standingCentres(layer, seat)[target.index]!
        : point.position;
    const projected = worldToPane3D(viewProj, rect, at);
    if (projected === null) return;
    // `worldToPane3D` answers top-down; overlay pixels run bottom-up. One flip, here.
    const center: [number, number] = [projected[0], rect.height - 1 - projected[1]];
    const radiusMm = point.radiusMm ?? layer.radiusMm;

    let discPx: number | null;
    if (slice !== null && isSliceView(view)) {
      const n = slice.normal;
      const p = point.position;
      const d = n[0] * p[0] + n[1] * p[1] + n[2] * p[2] + slice.offset;
      discPx = discRadiusPx(layer, radiusMm, d, view.camera.mmPerPx, input.uiScale);
    } else {
      discPx = billboardRadiusPx(viewProj, rect, at, radiusMm);
    }
    if (discPx === null) return;
    drawPointRing(b, m, center, discPx, widthPx, color);
  };

  if (sel !== null) ringFor(sel, POINT_RING_WIDTH_PX);
  if (hot !== null && (sel === null || hot.layerId !== sel.layerId || hot.index !== sel.index)) {
    ringFor(hot, POINT_HOT_RING_WIDTH_PX);
  }
}

/**
 * A 3D pane's billboard radius in pane pixels: the projected distance from the centre to a point
 * `radiusMm` away along the **camera's right**, which is the axis `shaders/points.ts` expands the
 * billboard on. Reading `viewProj`'s rows is how `passes/derived.ts` builds that basis, so the ring
 * and the hemisphere cannot disagree.
 */
function billboardRadiusPx(
  viewProj: mat4,
  rect: ViewportRect,
  center: vec3,
  radiusMm: number
): number | null {
  const rx = viewProj[0] ?? 1;
  const ry = viewProj[4] ?? 0;
  const rz = viewProj[8] ?? 0;
  const len = Math.hypot(rx, ry, rz);
  if (!(len > 1e-9)) return null;
  const edge: vec3 = [
    center[0] + (rx / len) * radiusMm,
    center[1] + (ry / len) * radiusMm,
    center[2] + (rz / len) * radiusMm,
  ];
  const a = worldToPane3D(viewProj, rect, center);
  const c = worldToPane3D(viewProj, rect, edge);
  if (a === null || c === null) return null;
  return Math.hypot(c[0] - a[0], c[1] - a[1]);
}

/**
 * §8's colour bars: "one per visible scalar layer — colormap, numeric ticks at the scale endpoints
 * and at `mid` for heat, the threshold cut drawn as a notch, the field name, and units".
 *
 * Bottom-to-top in layer order, so a bar's slot matches its row in §8's layer panel. A label volume
 * has no bar (it has the region panel instead) and `volumeColorbarSpec` returns `null` for it, as it
 * does for a layer with `showColorbar` off.
 *
 * §11 requires these in **every** golden from Phase 2 on. They are off by default
 * (`Annotations.colorbars`, `scene/defaults.ts`) because turning them on by default would move every
 * Phase-1 golden, which is a `docs/DECISIONS.md` conversation and not a patch.
 */
function drawColorbars(
  b: OverlayBuilder,
  view: View,
  rect: ViewportRect,
  input: DrawInput,
  textColor: vec4
): void {
  const m = overlayMetrics(rect.width, rect.height, input.uiScale);
  const inset = input.paneHeaderPx ?? 0;
  let slot = 0;
  for (const layer of input.scene.layers) {
    if (layer.kind !== 'volume' || !visibleIn(layer, view)) continue;
    const ds = input.scene.datasets.get(layer.datasetId);
    if (ds === undefined || ds.kind !== 'volume') continue;
    const baked = input.store.lut(layer.scale, layer.colormap, layer.colormapNegative);
    const spec = volumeColorbarSpec(layer, ds, baked);
    if (spec === null) continue;
    drawColorbar(b, m, spec, textColor, slot, inset);
    slot += 1;
  }
  // Appended (shared-file rule, 2026-08-28): the glyph magnitude bar, which is a *third* producer —
  // a mesh layer can show a field bar and a glyph bar at once, because they describe two different
  // quantities (the surface's scalar and the arrows' magnitude) and stacking them is what §8's "one
  // per visible scalar layer" means when a layer carries two.
  for (const layer of input.scene.layers) {
    if (layer.kind !== 'mesh' || !visibleIn(layer, view)) continue;
    const ds = input.scene.datasets.get(layer.datasetId);
    if (ds === undefined || ds.kind !== 'mesh') continue;
    const spec = glyphColorbarSpec(layer, ds);
    if (spec === null) continue;
    drawColorbar(b, m, spec, textColor, slot, inset);
    slot += 1;
  }

  // Appended (shared-file rule): the **non-volume** half of §8's "one bar per visible scalar layer".
  //
  // E-DERIVED's item is "the mesh colour bar: produce a `ColorbarSpec` from `MeshFieldInfo` … and
  // hand it to E-SLICE's `overlay/colorbar.ts`". The producer shipped as `MeshRuntime.colorbarSpec`
  // and this loop is the hand-off, which did not: the loop above is `layer.kind !== 'volume'` →
  // `continue`, so a mesh coloured by `TI_max` over [1.09e-12, 10.29] drew no scale at all — and the
  // golden `derived-mesh-colorbar` could not exist, which is why it did not.
  //
  // A second pass rather than a branch inside the first, because a volume's bar is built from the
  // scene (layer + dataset + baked LUT) and everything else's from its runtime; bars stack volumes
  // first, then the rest, in layer order within each.
  for (const layer of input.scene.layers) {
    if (layer.kind === 'volume' || !visibleIn(layer, view)) continue;
    const spec = input.runtimes.get(layer.id)?.colorbarSpec?.('right') ?? null;
    if (spec === null) continue;
    drawColorbar(b, m, spec, textColor, slot, inset);
    slot += 1;
  }
}

/**
 * §8's corner annotation: "view name, slice index of the active volume layer, world RAS" — plus
 * R2's `×zoom` readout.
 *
 * **The zoom line appears only when the pane is not at its fit.** R2 asks the corner info to "gain a
 * `×zoom` readout"; a line that is always there would shift the other three up by one row in every
 * pane of every picture, which means regenerating six Phase-1 goldens — including two a closed gate
 * photographed — to say `ZOOM 1.00X` under an image nobody zoomed. At the fit the readout has
 * nothing to report, so it reports nothing, and the moment a user zooms it appears. The threshold is
 * half a percent, well inside the rounding of the two decimals it prints.
 *
 * The fit it is measured against is `DrawInput.viewFit`, the value the pane was last **fitted** at,
 * not a fit recomputed for the pane's current size — see that field for why.
 */
function sliceCornerLines(view: SliceView, scene: Scene, fit0: number | undefined): string[] {
  const lines = [view.mode.toUpperCase()];
  const c = scene.cursor;
  lines.push(`RAS ${fmt(c[0])} ${fmt(c[1])} ${fmt(c[2])}`);
  const top = topVolume(scene);
  if (top !== null) {
    const v = worldToVoxel(top.ds, c);
    lines.push(`SLICE ${Math.round(sliceIndex(view, top.ds, v))}`);
  }
  const fit = fit0;
  if (fit !== undefined && view.camera.mmPerPx > 0) {
    const zoom = fit / view.camera.mmPerPx;
    if (Math.abs(zoom - 1) > 0.005) lines.push(`ZOOM ${zoom.toFixed(2)}X`);
  }
  return lines;
}

function fmt(v: number): string {
  return (Math.round(v * 10) / 10).toFixed(1);
}

/**
 * §8's corner "slice index of the active volume layer": the cursor's index **along the voxel axis
 * the plane actually steps along**, derived from that volume's affine exactly the way the edge
 * letters are derived from it — never a voxel axis hardcoded per view mode.
 *
 * The reference dataset is why: `m2m_ernie/T1.nii.gz` maps `world x ← k`, `world y ← −i`,
 * `world z ← j` `[DATA]`, so an axial plane steps along voxel `j` and a sagittal one along voxel
 * `k`. A `mode === 'sagittal' ? voxel[0] : …` table reports two of the three panes' numbers swapped
 * on every SimNIBS `m2m` volume. Oblique reports the dominant axis, which is the same rule.
 */
function sliceIndex(view: SliceView, ds: VolumeDataset, voxel: vec3): number {
  return voxel[voxelAxisAlong(view.normal, ds.affine).axis];
}

/**
 * One legend line per visible mesh layer whose glyphs are on — `derived/glyph-scale.ts` writes the
 * sentence, this only decides which layers get one and in what order.
 */
function glyphLegendLines(input: DrawInput, view: View, inPlane = false): string[] {
  const out: string[] = [];
  for (const layer of input.scene.layers) {
    if (layer.kind !== 'mesh' || layer.glyphs === undefined || !visibleIn(layer, view)) continue;
    if (inPlane && layer.glyphs.in2D !== true) continue;
    const ds = input.scene.datasets.get(layer.datasetId);
    if (ds === undefined || ds.kind !== 'mesh') continue;
    const spec = layer.glyphs;
    out.push(
      glyphLegendLine(
        spec,
        ds.fields.find((f) => f.name === spec.field.name && f.source === spec.field.source),
        inPlane
      )
    );
  }
  return out;
}

/**
 * §7.5's measurements, drawn in **every pane that contains their points** (directed task 11).
 *
 * "Contains" is the whole of the per-pane decision, and it differs by pane kind:
 *
 * * a **3D** pane contains any point in front of its eye, so every measurement is drawn there;
 * * a **2D** pane shows one plane, so it draws a measurement only when *all* of its points are
 *   within `MEASURE_SLAB_MM` of that plane. Drawing one whose far end is 40 mm away would put a
 *   segment across an image that segment has nothing to do with — the smear the point-label slab
 *   above exists to prevent — and would print a length nothing in the picture is that long.
 *
 * Both kinds project through the pane's own `viewProj`, which is exact for the orthographic 2D case
 * and correct for the perspective 3D one, so a measurement placed in the axial pane and read off
 * the 3D pane is the same two endpoints rather than two derivations that must be kept in step.
 *
 * The colour is the theme's, unless the measurement carries an override (§4.5's optional `color`).
 */
function drawMeasurements(
  b: OverlayBuilder,
  view: View,
  rect: ViewportRect,
  viewProj: mat4,
  input: DrawInput,
  theme: OverlayTheme
): void {
  const scene = input.scene;
  const draft = input.measureDraft ?? null;
  const shown = scene.annotations.marks !== false;
  if ((!shown || scene.measurements.length === 0) && (draft === null || draft.length === 0)) return;
  const m = overlayMetrics(rect.width, rect.height, input.uiScale);
  const plane = isSliceView(view) ? slicePlane(view, scene.cursor) : null;
  const sel = input.annotationSelection ?? null;

  if (shown) {
    for (const measurement of scene.measurements as Measurement[]) {
      const points = placeOnPane(measurement.points, null, plane, viewProj, rect);
      if (points === null) continue;
      const selected = sel?.kind === 'measurement' && sel.id === measurement.id;
      drawMeasurement(
        b,
        m,
        { points, label: formatMeasurement(measurement) },
        selected ? theme.select : (measurement.color ?? theme.measure)
      );
    }
  }
  // The gesture in progress: the points clicked so far, with no label — there is no length yet, and
  // a "0.0 MM" under a single click would be a number the user did not ask for.
  if (draft !== null && draft.length > 0) {
    const points = placeOnPane(draft, null, plane, viewProj, rect);
    if (points !== null) drawMeasurement(b, m, { points, label: '' }, theme.measure);
  }
}

/**
 * Where a mark's or measurement's points land in a pane, bottom-left origin, or `null` when the pane
 * does not draw it: a 2D pane only when every point is within `MEASURE_SLAB_MM` of its plane and, for
 * a mark (`normal`), the planes are parallel. One rule for the draw and for {@link annotationAt}.
 */
function placeOnPane(
  points: readonly vec3[],
  normal: vec3 | null,
  plane: ReturnType<typeof slicePlane> | null,
  viewProj: mat4,
  rect: ViewportRect
): [number, number][] | null {
  if (plane !== null && normal !== null) {
    const n = plane.normal;
    const cos = n[0] * normal[0] + n[1] * normal[1] + n[2] * normal[2];
    if (Math.abs(cos) < 0.999) return null;
  }
  const out: [number, number][] = [];
  for (const p of points) {
    if (plane !== null && !onPlane(plane, p)) return null;
    const q = worldToPane3D(viewProj, rect, p);
    if (q === null) return null;
    // Every overlay item is bottom-left origin; `worldToPane3D` answers top-left, like `readPixel`.
    out.push([q[0], rect.height - 1 - q[1]]);
  }
  return out;
}

/**
 * The mark or measurement a pane draws within `radiusPx` of the pane pixel `(x, y)` (top-left
 * origin), nearest wins (2026-12-12). Hidden annotations answer nothing.
 */
export function annotationAt(
  view: View,
  rect: ViewportRect,
  viewProj: mat4,
  scene: Scene,
  x: number,
  y: number,
  radiusPx: number
): AnnotationRef | null {
  if (scene.annotations.marks === false) return null;
  const plane = isSliceView(view) ? slicePlane(view, scene.cursor) : null;
  const px = x;
  const py = rect.height - 1 - y;
  let best: AnnotationRef | null = null;
  let bestD = radiusPx;
  const consider = (
    ref: AnnotationRef,
    points: [number, number][] | null,
    closed: boolean
  ): void => {
    if (points === null) return;
    const n = points.length;
    for (let i = 0; i + 1 < n + (closed ? 1 : 0); i += 1) {
      const a = points[i]!;
      const c = points[(i + 1) % n]!;
      const d = segmentDistance(px, py, a, c);
      if (d <= bestD) {
        bestD = d;
        best = ref;
      }
    }
  };
  for (const ms of scene.measurements)
    consider(
      { kind: 'measurement', id: ms.id },
      placeOnPane(ms.points, null, plane, viewProj, rect),
      false
    );
  for (const mk of scene.marks)
    consider(
      { kind: 'mark', id: mk.id },
      placeOnPane(mk.points, mk.normal, plane, viewProj, rect),
      mk.kind === 'lasso'
    );
  return best;
}

function segmentDistance(x: number, y: number, a: [number, number], c: [number, number]): number {
  const dx = c[0] - a[0];
  const dy = c[1] - a[1];
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.min(1, Math.max(0, ((x - a[0]) * dx + (y - a[1]) * dy) / len2));
  return Math.hypot(x - (a[0] + t * dx), y - (a[1] + t * dy));
}

/**
 * §7.5's marks (2026-12-12): always in the 3D pane, and in a 2D pane only when the pane's plane is
 * the one the mark was drawn on — parallel normals and every point within `MEASURE_SLAB_MM`.
 */
function drawMarks(
  b: OverlayBuilder,
  view: View,
  rect: ViewportRect,
  viewProj: mat4,
  input: DrawInput,
  theme: OverlayTheme
): void {
  const scene = input.scene;
  const draft = input.markDraft ?? null;
  const shown = scene.annotations.marks !== false;
  if ((!shown || scene.marks.length === 0) && draft === null) return;
  const m = overlayMetrics(rect.width, rect.height, input.uiScale);
  const plane = isSliceView(view) ? slicePlane(view, scene.cursor) : null;
  const sel = input.annotationSelection ?? null;

  for (const mark of shown ? (scene.marks as Mark[]) : []) {
    const points = placeOnPane(mark.points, mark.normal, plane, viewProj, rect);
    if (points === null) continue;
    const label =
      mark.kind === 'arrow' ? (mark.text ?? '') : mark.kind === 'lasso' ? formatMarkArea(mark) : '';
    const selected = sel?.kind === 'mark' && sel.id === mark.id;
    drawMark(b, m, { kind: mark.kind, points, label }, selected ? theme.select : theme[mark.kind]);
  }
  // The stroke in progress: no label until it is committed.
  if (draft !== null && draft.points.length > 0) {
    const points = placeOnPane(draft.points, null, plane, viewProj, rect);
    if (points !== null) drawMark(b, m, { kind: draft.kind, points, label: '' }, theme[draft.kind]);
  }
}
