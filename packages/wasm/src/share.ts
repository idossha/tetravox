/** One fetch and one compile of the wasm per page, however many dataset workers it starts (§5 rule 1). */

import type { SharedWasm } from '@tetravox/protocol';

let compiled: Promise<WebAssembly.Module | null> | null = null;

/**
 * Give `worker` the page's compiled module. Call it before the worker's first request. A server that
 * sends the wrong type, or no file, leaves the worker to load its own, and the next worker to try again.
 */
export function shareWasm(worker: Worker): void {
  compiled ??= WebAssembly.compileStreaming(
    fetch(new URL('../pkg/tvx_wasm_bg.wasm', import.meta.url))
  ).catch(() => {
    compiled = null;
    return null;
  });
  worker.postMessage({ kind: 'wasm' } satisfies SharedWasm);
  void compiled.then((module) => worker.postMessage({ kind: 'wasm', module } satisfies SharedWasm));
}
