/**
 * §7.3.1's volume raycast pass — 3D panes only, after every geometry pass and before the overlay,
 * so the crosshair and the chrome draw over it.
 *
 * One full-pane triangle per raycast layer, in layer order, blended `SRC_ALPHA, ONE_MINUS_SRC_ALPHA`
 * over what is already there with no depth test (`GL_STATE.blend2d`). The ray set-up, sampling and
 * colour are the shader's (`shaders/raycast.ts`); the uniforms that decide value, filter, colour and
 * gate are the slice's own (`bindSliceSampling`), so a raycast cannot disagree with a slice.
 *
 * Before the draws the pane's depth is blitted into a single-sample depth texture (§7.0.4: an MS→SS
 * `DEPTH_BUFFER_BIT` blit is legal), which the shader reads to end each ray at opaque geometry. Pass 2
 * writes no depth, so the copy holds pass 1's opaque work only.
 */

import { mat4 as glMat4 } from 'gl-matrix';
import { Program } from '../../gl/program';
import { VertexArray } from '../../gl/buffer';
import { GL_STATE } from '../../gl/state';
import type { GlState } from '../../gl/state';
import { RAYCAST_FS, RAYCAST_VS } from '../../shaders';
import { isSliceView } from '../../scene/store';
import type { RaycastDrawItem } from '../../layers/runtime';
import { bindSliceSampling } from './slice';
import { collectDrawItems } from './pass';
import type { FramePass, PassContext } from './pass';
import { raycastOpacity, raycastScale, raycastStepMm } from '../raycast-math';

export class RaycastPass implements FramePass {
  readonly name = 'raycast' as const;

  readonly #gl: WebGL2RenderingContext;
  readonly #state: GlState;
  readonly #vao: VertexArray;
  readonly #invViewProj = new Float32Array(16);
  /** Compiled on first use, so a scene that never raycasts never pays for the program. */
  #program: Program | null = null;
  #depthFbo: WebGLFramebuffer | null = null;
  #depth: WebGLTexture | null = null;
  #depthSize = '';

  constructor(gl: WebGL2RenderingContext, state: GlState) {
    this.#gl = gl;
    this.#state = state;
    this.#vao = new VertexArray(gl);
  }

  run(ctx: PassContext): void {
    const { view, rect, viewProj, input } = ctx;
    if (isSliceView(view)) return;
    const items = collectDrawItems(input, view).filter(
      (i): i is RaycastDrawItem => i.kind === 'raycast'
    );
    if (items.length === 0) return;
    const gl = this.#gl;
    this.#program ??= new Program(gl, RAYCAST_VS, RAYCAST_FS);
    const prog = this.#program;
    if (glMat4.invert(this.#invViewProj, viewProj as unknown as glMat4) === null) return;

    this.#copyDepth(rect);
    this.#state.apply(GL_STATE.blend2d);
    this.#state.clipDistances(0);
    prog.use();
    gl.activeTexture(gl.TEXTURE4);
    gl.bindTexture(gl.TEXTURE_2D, this.#depth);
    prog.int('uDepth', 4);
    prog.mat4('uInvViewProj', this.#invViewProj);
    prog.vec4('uViewport', [rect.x, rect.y, rect.width, rect.height]);
    this.#vao.bind();
    for (const item of items) {
      // The normal only feeds §7.3's slab uniforms, which the ray program does not have.
      const layer = { ...item.layer, scale: raycastScale(item.layer) };
      bindSliceSampling(gl, prog, { ...item, layer }, input, [0, 0, 1]);
      prog.float('uStepMm', raycastStepMm(item.ds.spacing));
      prog.float('uOpacity', item.layer.opacity);
      const composite = item.layer.raycast?.mode === 'composite';
      prog.int('uMode', composite ? 1 : 0);
      if (composite) {
        const r = raycastOpacity(item.layer);
        prog.vec3('uRamp', [r.lo, r.hi, Math.min(1, Math.max(0, r.max))]);
      }
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    VertexArray.unbind(gl);
    gl.activeTexture(gl.TEXTURE4);
    gl.bindTexture(gl.TEXTURE_2D, null);
  }

  /** Copy this pane's depth out of the frame's framebuffer into the single-sample texture. */
  #copyDepth(rect: PassContext['rect']): void {
    const gl = this.#gl;
    const target = gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING) as WebGLFramebuffer | null;
    const w = gl.drawingBufferWidth;
    const h = gl.drawingBufferHeight;
    const size = `${w}x${h}`;
    if (size !== this.#depthSize) {
      this.#disposeDepth();
      this.#depth = gl.createTexture();
      this.#depthFbo = gl.createFramebuffer();
      gl.activeTexture(gl.TEXTURE4);
      gl.bindTexture(gl.TEXTURE_2D, this.#depth);
      // The copy's format must be the source's or the blit is INVALID_OPERATION, and Chromium backs
      // a `depth: true, stencil: false` canvas with packed depth-stencil: DEPTH_COMPONENT24 fails on
      // SwiftShader and ANGLE/Metal alike, with and without MSAA, while this does (2026-12-12).
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH24_STENCIL8, w, h);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, this.#depthFbo);
      gl.framebufferTexture2D(
        gl.DRAW_FRAMEBUFFER,
        gl.DEPTH_STENCIL_ATTACHMENT,
        gl.TEXTURE_2D,
        this.#depth,
        0
      );
      this.#depthSize = size;
    }
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, target);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, this.#depthFbo);
    const x1 = rect.x + rect.width;
    const y1 = rect.y + rect.height;
    gl.blitFramebuffer(
      rect.x,
      rect.y,
      x1,
      y1,
      rect.x,
      rect.y,
      x1,
      y1,
      gl.DEPTH_BUFFER_BIT,
      gl.NEAREST
    );
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, target);
  }

  #disposeDepth(): void {
    this.#gl.deleteTexture(this.#depth);
    this.#gl.deleteFramebuffer(this.#depthFbo);
    this.#depth = null;
    this.#depthFbo = null;
    this.#depthSize = '';
  }

  dispose(): void {
    this.#program?.dispose();
    this.#vao.dispose();
    this.#disposeDepth();
  }
}
