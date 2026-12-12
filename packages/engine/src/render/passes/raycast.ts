/**
 * §7.3.1's volume raycast pass — 3D panes only, after every geometry pass and before the overlay,
 * so the crosshair and the chrome draw over it.
 *
 * One full-pane triangle per raycast layer, in layer order, blended `SRC_ALPHA, ONE_MINUS_SRC_ALPHA`
 * over what is already there with no depth test (`GL_STATE.blend2d`). The ray set-up, sampling and
 * colour are the shader's (`shaders/raycast.ts`); the uniforms that decide value, filter, colour and
 * gate are the slice's own (`bindSliceSampling`), so a raycast cannot disagree with a slice.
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
import { raycastStepMm } from '../raycast-math';

export class RaycastPass implements FramePass {
  readonly name = 'raycast' as const;

  readonly #gl: WebGL2RenderingContext;
  readonly #state: GlState;
  readonly #vao: VertexArray;
  readonly #invViewProj = new Float32Array(16);
  /** Compiled on first use, so a scene that never raycasts never pays for the program. */
  #program: Program | null = null;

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

    this.#state.apply(GL_STATE.blend2d);
    this.#state.clipDistances(0);
    prog.use();
    prog.mat4('uInvViewProj', this.#invViewProj);
    prog.vec4('uViewport', [rect.x, rect.y, rect.width, rect.height]);
    this.#vao.bind();
    for (const item of items) {
      bindSliceSampling(gl, prog, item, input);
      prog.float('uStepMm', raycastStepMm(item.ds.spacing));
      prog.float('uOpacity', item.layer.opacity);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    VertexArray.unbind(gl);
  }

  dispose(): void {
    this.#program?.dispose();
    this.#vao.dispose();
  }
}
