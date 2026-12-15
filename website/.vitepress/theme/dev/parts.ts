/**
 * The parts of the developer map (DevHub.vue). Every sentence here is checked against the code and
 * docs/ARCHITECTURE.md; the section it comes from is in the `read` link. Order is the order the data
 * travels, which is also the keyboard order and the order of the narrow-screen list.
 */
export type PartId =
  | 'main'
  | 'scheme'
  | 'worker'
  | 'bindings'
  | 'kernels'
  | 'protocol'
  | 'engine'
  | 'api'
  | 'renderer'
  | 'host'
  | 'extensions'
  | 'ipc';

export interface Part {
  id: PartId;
  /** A process or thread that does work, or the seam between two of them. */
  kind: 'block' | 'seam';
  name: string;
  sub: string;
  /** x, y, width, height on the 1040 x 360 drawing. */
  box: [number, number, number, number];
  does: string;
  rule: string;
  code: [string, string][];
  read: [string, string][];
}

const GH = 'https://github.com/idossha/tetravox/';
const tree = (path: string): [string, string] => [path, `${GH}tree/main/${path}`];
const blob = (path: string): [string, string] => [path.split('/').pop()!, `${GH}blob/main/${path}`];
/** A link to the architecture chapter that holds section `n`, at that section when it is not the chapter. */
const ch = (n: string, title: string): [string, string] => {
  const chapter = n.startsWith('6.5') ? '6.5' : n.split('.')[0];
  const at = n === chapter ? '' : `#s${n.replaceAll('.', '-')}`;
  return [`${title} (§${n})`, `/developers/architecture-${chapter.replace('.', '-')}${at}`];
};

export const PARTS: Part[] = [
  {
    id: 'main',
    kind: 'block',
    name: 'Main process',
    sub: 'Electron, Node',
    box: [100, 150, 160, 60],
    does: 'Owns the window, the menus, the dialogs and the disk. It serves the app and your files over its own <code>tetravox://</code> scheme, checks for updates, and runs <code>--job</code> batch renders in a window that is never shown.',
    rule: 'It reads only files you named. A path is admitted from the Open dialog, a drop or the command line; every other request is answered with 403.',
    code: [tree('packages/app/src/main')],
    read: [ch('5', 'Processes and threads'), ch('8', 'The app')],
  },
  {
    id: 'scheme',
    kind: 'seam',
    name: 'tetravox://file/',
    sub: 'streamed',
    box: [266, 140, 128, 32],
    does: 'How a file’s bytes travel. The dataset worker fetches a streaming response straight from the disk, and inflates gzip as it arrives.',
    rule: 'Bytes never cross IPC and never touch the UI thread.',
    code: [blob('packages/app/src/main/protocol.ts'), blob('packages/app/src/main/paths.ts')],
    read: [ch('5', 'Processes and threads')],
  },
  {
    id: 'worker',
    kind: 'block',
    name: 'Dataset worker',
    sub: 'one per file you open',
    box: [400, 150, 180, 60],
    does: 'Each dataset gets its own Web Worker with its own WebAssembly instance. It loads and parses the file, then answers the engine: cut a plane, isolate regions, build isosurfaces, sample values at points.',
    rule: 'One worker per dataset. Closing a dataset terminates its worker, the only way to give WebAssembly memory back, and also the only way to cancel a load.',
    code: [
      blob('packages/wasm/src/compute-worker.ts'),
      blob('packages/wasm/src/compute-client.ts'),
    ],
    read: [ch('5', 'Processes and threads')],
  },
  {
    id: 'bindings',
    kind: 'seam',
    name: 'WebAssembly client',
    sub: 'frozen',
    box: [500, 226, 150, 34],
    does: 'Handle-based <code>wasm-bindgen</code> exports from <code>tvx-wasm</code>, and the TypeScript client over them in <code>packages/wasm</code>.',
    rule: 'Results are owned buffers, never views into WebAssembly memory, because growing that memory detaches every view. The client interface is frozen.',
    code: [blob('packages/wasm/src/index.ts'), tree('crates/tvx-wasm')],
    read: [ch('6.4', 'Worker-side exports'), ch('12.3', 'Interface freeze')],
  },
  {
    id: 'kernels',
    kind: 'block',
    name: 'Rust kernels',
    sub: 'compiled to WebAssembly',
    box: [400, 276, 180, 60],
    does: 'Readers for NIfTI, MGH, NRRD, MetaImage, Gmsh, GIfTI, FreeSurfer, STL, PLY, OBJ, VTK, OFF, MEDIT, TRX, TCK and TRK, and the geometry: surface extraction, plane cuts, marching cubes, point location. The parsing and geometry crates carry no WebAssembly-specific code, so they also build natively.',
    rule: 'Single-threaded, permanently: no WebAssembly threads, no <code>rayon</code>, no nightly Rust. Parallelism comes from having one worker per dataset.',
    code: [tree('crates')],
    read: [ch('6', 'Rust crates'), ch('1', 'Stack decisions')],
  },
  {
    id: 'protocol',
    kind: 'seam',
    name: 'Worker protocol',
    sub: 'frozen',
    box: [586, 136, 108, 36],
    does: 'Typed requests and replies between the engine and each worker, with progress, latest-wins scheduling and cancellation. Results arrive as transferred buffers, not copies.',
    rule: 'An argument buffer is transferred only when the op table marks it donated. Anything else is cloned, so the UI thread never loses an array it still reads.',
    code: [blob('packages/protocol/src/index.ts')],
    read: [ch('6.5', 'Worker protocol'), ch('12.3', 'Interface freeze')],
  },
  {
    id: 'engine',
    kind: 'block',
    name: 'WebGL2 engine',
    sub: 'TypeScript',
    box: [700, 150, 160, 60],
    does: 'A renderer written for this app, with no 3D library underneath: one WebGL2 context and one depth buffer for volumes, meshes, surfaces and tracts, with slices, clip planes, picking and overlays.',
    rule: 'Every rendering feature ships pixel values computed by hand on a synthetic scene, then a golden image for regression.',
    code: [tree('packages/engine/src')],
    read: [ch('7', 'Engine'), ch('11', 'Rendering verification')],
  },
  {
    id: 'api',
    kind: 'seam',
    name: 'api.ts',
    sub: 'frozen',
    box: [790, 102, 84, 32],
    does: 'The engine facade: every call the interface makes, and through it every <code>--job</code>. The scene model it speaks is <code>scene/types.ts</code>.',
    rule: 'Frozen. A change edits the contract in the same commit, and anything added must behave exactly as before when it is left out. A mock engine satisfies it with no GPU.',
    code: [blob('packages/engine/src/api.ts'), blob('packages/engine/src/scene/types.ts')],
    read: [ch('4', 'Data model'), ch('12.3', 'Interface freeze')],
  },
  {
    id: 'renderer',
    kind: 'block',
    name: 'Interface',
    sub: 'React',
    box: [700, 24, 160, 60],
    does: 'Panels, toolbar, keyboard and dialogs, in React 19 with a small Zustand store. It tells the engine what to draw and never draws itself.',
    rule: 'Nothing heavy runs on this thread. Parsing, de-indexing, normals and vertex-buffer expansion all happen in a worker.',
    code: [tree('packages/app/src/renderer/src')],
    read: [ch('8', 'The app'), ch('5', 'Processes and threads')],
  },
  {
    id: 'host',
    kind: 'seam',
    name: 'host.ts',
    sub: 'frozen',
    box: [884, 96, 72, 32],
    does: 'The one surface an extension is written against: a panel, commands, keys from a fixed pool, files, and a block of its own in the saved scene.',
    rule: 'Frozen, like the engine facade. An extension that needs more gets a new host member, never a reach into the app.',
    code: [blob('packages/app/src/renderer/src/modules/host.ts')],
    read: [ch('13', 'Extensions'), ch('12.3', 'Interface freeze')],
  },
  {
    id: 'extensions',
    kind: 'block',
    name: 'Extensions',
    sub: 'own repositories',
    box: [920, 24, 120, 60],
    does: 'Tools with their own panel, keys and files, downloaded from File ▸ Extensions… and loaded as one JavaScript file each.',
    rule: 'An extension imports the host and engine types only, never the store or the engine itself. ESLint enforces it, and a test reads the source again to prove it.',
    code: [tree('packages/app/src/renderer/src/modules')],
    read: [['Write an extension', '/developers/extensions'], ch('13', 'Extensions')],
  },
  {
    id: 'ipc',
    kind: 'seam',
    name: 'IPC and preload',
    sub: 'small JSON only',
    box: [340, 38, 180, 32],
    does: 'The bridge between the main process and the interface: dialogs, menus, paths, command-line arguments, and finished screenshots for a job.',
    rule: 'Dataset bytes never go this way. Electron IPC copies every buffer it carries.',
    code: [blob('packages/app/src/preload/index.ts')],
    read: [ch('5', 'Processes and threads')],
  },
];
