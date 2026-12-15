<script lang="ts">
/** Shared by every scene on the page: once one has started, the next downloads only its own data. */
const engineLoaded = ref(false);
</script>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import { withBase } from 'vitepress';
import { isLinked, type ReadOut, type SceneId } from './contract';
import { ENGINE_BYTES, SCENES } from './scenes';
import type { LiveRuntime } from './runtime';

const props = defineProps<{ scene: SceneId; threshold?: number }>();
const emit = defineEmits<{
  ready: [];
  failed: [reason: string];
  touched: [];
  readout: [value: ReadOut];
}>();

const info = computed(() => SCENES[props.scene]);
const linked = computed(() => isLinked(props.scene));
/** The scene whose still picture is loaded: not one that is only ever shown live. */
const still = ref(props.scene);
const root = ref<HTMLElement>();
const host = ref<HTMLElement>();
/** poster → loading → live; any failure goes back to poster for good. */
const state = ref<'poster' | 'loading' | 'live'>('poster');
const failed = ref(false);
/** The poster covers the canvas until the scene asked for has drawn. */
const covered = ref(true);
/** Touch screens, Save-Data and slow links wait for a press instead of downloading on their own. */
const askFirst = ref(false);
const coarse = ref(false);
/** On touch, one finger scrolls the page until the visitor chooses to turn the model. */
const turning = ref(false);

const runtime = shallowRef<LiveRuntime>();
let canvas: HTMLCanvasElement | undefined;
let cleanup: (() => void)[] = [];
let shown: SceneId | undefined;
let onScreen = false;
let entered = false;
let wasTouched = false;
let pendingThreshold: number | undefined;
let cleanupMount = () => {};

const label = computed(
  () =>
    `${info.value.posterAlt} ${
      linked.value
        ? 'Arrow keys and Page Up or Page Down move the crosshair.'
        : 'Arrow keys turn the model.'
    }`
);
const megabytes = computed(() =>
  ((info.value.bytes + (engineLoaded.value ? 0 : ENGINE_BYTES)) / 1e6).toFixed(1)
);

const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * A software renderer (SwiftShader, llvmpipe) takes about 100 ms a frame here, which would stall the
 * page during the entrance; it waits for a press instead and draws at one pixel per CSS pixel.
 */
let software = false;
function detectSoftware(): boolean {
  const gl = document.createElement('canvas').getContext('webgl2');
  if (!gl) return false;
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  const name = String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
  gl.getExtension('WEBGL_lose_context')?.loseContext();
  return /swiftshader|llvmpipe|softpipe|software|basic render/i.test(name);
}

function fail(reason: string) {
  if (failed.value) return;
  failed.value = true;
  teardown();
  still.value = props.scene;
  state.value = 'poster';
  covered.value = true;
  emit('failed', reason);
}

function touched() {
  runtime.value?.stopEntrance();
  if (wasTouched) return;
  wasTouched = true;
  emit('touched');
}

function pageColour(): { rgb: [number, number, number]; light: boolean } {
  const light = !document.documentElement.classList.contains('dark');
  const hex = getComputedStyle(root.value ?? document.documentElement)
    .getPropertyValue('--t-bg')
    .trim();
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  const rgb = m
    ? ([1, 2, 3].map((i) => parseInt(m[i], 16) / 255) as [number, number, number])
    : ([0.086, 0.094, 0.11] as [number, number, number]);
  return { rgb, light };
}

function applyTheme() {
  const r = runtime.value;
  if (!r) return;
  // Slices stay black in every theme; 3D scenes sit on the page itself.
  const { rgb, light } = pageColour();
  r.setTheme(linked.value ? [0, 0, 0] : rgb, light && !linked.value);
}

/** Resolve when the engine has drawn the scene it was last given. */
function nextFrame(r: LiveRuntime): Promise<void> {
  return new Promise((done) => {
    const off = r.engine.on('frame', () => {
      off();
      done();
    });
    r.engine.requestRender();
  });
}

async function start() {
  if (state.value !== 'poster' || failed.value || !host.value) return;
  state.value = 'loading';
  try {
    const { LiveRuntime } = await import('./runtime');
    engineLoaded.value = true;
    if (!host.value) return;
    canvas = document.createElement('canvas');
    canvas.className = 'live-canvas';
    host.value.appendChild(canvas);
    const dpr = software ? 1 : Math.min(window.devicePixelRatio || 1, 2);
    const resize = () => {
      if (!canvas || !host.value) return;
      const w = host.value.clientWidth;
      const h = host.value.clientHeight;
      const width = Math.max(1, Math.round(w * dpr));
      const height = Math.max(1, Math.round(h * dpr));
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
        runtime.value?.resize(w / Math.max(1, h));
        runtime.value?.engine.requestRender();
      }
    };
    resize();
    const mine = canvas;
    canvas.addEventListener('webglcontextlost', (e) => {
      if (canvas !== mine) return;
      e.preventDefault();
      fail(
        'The graphics card reset the 3D view, so the picture stays still. Reload the page to try again.'
      );
    });
    let r: LiveRuntime;
    try {
      r = new LiveRuntime({
        canvas,
        dpr,
        software,
        base: (f) => new URL(withBase(f), location.origin).href,
        onReadout: (v) => emit('readout', v),
        onFailed: fail,
      });
    } catch {
      fail(
        'This browser cannot draw WebGL 2, so the picture stays still. A current Chrome, Edge, Firefox or Safari shows it live.'
      );
      return;
    }
    runtime.value = r;
    // `data-frames` counts the engine's draws, so a test can prove nothing draws while nothing moves.
    let frames = 0;
    cleanup.push(
      r.engine.on('frame', () => {
        if (root.value) root.value.dataset.frames = String(++frames);
      })
    );
    if (coarse.value) canvas.style.touchAction = 'auto';
    const ro = new ResizeObserver(resize);
    ro.observe(host.value);
    const mo = new MutationObserver(applyTheme);
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    cleanup.push(
      () => ro.disconnect(),
      () => mo.disconnect()
    );
    r.resize(host.value.clientWidth / Math.max(1, host.value.clientHeight));
    applyTheme();
    if (props.threshold !== undefined) r.setThreshold(props.threshold);
    await show(props.scene);
  } catch (e) {
    fail(
      e instanceof Error && /WebGL/i.test(e.message)
        ? 'This browser cannot draw WebGL 2, so the picture stays still. A current Chrome, Edge, Firefox or Safari shows it live.'
        : 'The scene’s data did not download. Check your connection and reload the page to try again.'
    );
  }
}

let showing = 0;
async function show(scene: SceneId) {
  const r = runtime.value;
  if (!r) return;
  const token = ++showing;
  // Between two linked scenes the slices stay up, at the visitor's point, until the new layer is here.
  if (shown === undefined || !isLinked(scene) || !isLinked(shown)) {
    still.value = scene;
    covered.value = true;
  }
  await r.show(scene);
  if (token !== showing || runtime.value !== r) return;
  applyTheme();
  const animate = scene === 'field' && !entered && !wasTouched && !reducedMotion() && !software;
  if (animate) r.entrance();
  entered = true;
  await nextFrame(r);
  if (token !== showing || runtime.value !== r) return;
  shown = scene;
  covered.value = false;
  r.prepareClicks();
  if (state.value !== 'live') {
    state.value = 'live';
    emit('ready');
  }
}

function teardown() {
  for (const f of cleanup) f();
  cleanup = [];
  // Forget the canvas first: destroy() releases the context, and that loss is not a failure.
  const c = canvas;
  canvas = undefined;
  runtime.value?.destroy();
  runtime.value = undefined;
  c?.remove();
}

// Input guards, in the capture phase so they run before the engine's own listeners on the canvas.
function onWheel(e: WheelEvent) {
  // A plain wheel or trackpad scroll belongs to the page; zoom needs Ctrl or Command.
  if (!(e.ctrlKey || e.metaKey)) {
    e.stopPropagation();
    return;
  }
  touched();
}
function onPointerDown(e: PointerEvent) {
  if ((e.target as Element).closest('button')) return;
  if (e.pointerType === 'touch' && !turning.value) {
    e.stopPropagation();
    tap = { id: e.pointerId, x: e.clientX, y: e.clientY };
    return;
  }
  touched();
}
/** A finger that came down and up in one place did not scroll the page: it answers like a click. */
let tap: { id: number; x: number; y: number } | undefined;
function onPointerUp(e: PointerEvent) {
  const from = tap;
  tap = undefined;
  if (!from || !canvas || e.pointerId !== from.id) return;
  if (Math.hypot(e.clientX - from.x, e.clientY - from.y) > 10) return;
  const at = { pointerType: 'mouse', clientX: e.clientX, clientY: e.clientY };
  canvas.dispatchEvent(new PointerEvent('pointerdown', { ...at, buttons: 1 }));
  canvas.dispatchEvent(new PointerEvent('pointerup', at));
}
function onPointerCancel() {
  tap = undefined;
}
function onPointerMove(e: PointerEvent) {
  if (e.pointerType === 'touch' && !turning.value) e.stopPropagation();
}
function onKey(e: KeyboardEvent) {
  if (e.target !== root.value || e.altKey || e.ctrlKey || e.metaKey) return;
  if (runtime.value?.key(e.key)) {
    e.preventDefault();
    touched();
  }
}
function setTurning(on: boolean) {
  turning.value = on;
  if (canvas) canvas.style.touchAction = on ? 'none' : 'auto';
  if (on) touched();
}

watch(
  () => props.scene,
  (s) => {
    if (runtime.value)
      void show(s).catch(() =>
        fail(
          'The scene’s data did not download. Check your connection and reload the page to try again.'
        )
      );
    else still.value = s;
  }
);
watch(
  () => props.threshold,
  (t, before) => {
    if (t === undefined) return;
    // Off screen nothing should draw: keep the value until the scene is back in view.
    if (!onScreen) {
      pendingThreshold = t;
      return;
    }
    runtime.value?.stopEntrance();
    runtime.value?.setThreshold(t);
    // The slider was moved over the still picture, which cannot follow it: bring the scene up.
    if (before !== undefined && askFirst.value) void start();
  }
);

onMounted(() => {
  coarse.value = matchMedia('(pointer: coarse)').matches;
  const conn = (
    navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }
  ).connection;
  software = detectSoftware();
  askFirst.value =
    software ||
    coarse.value ||
    conn?.saveData === true ||
    /(^|-)(2g|3g)$/.test(conn?.effectiveType ?? '');

  const io = new IntersectionObserver(([entry]) => {
    onScreen = entry.isIntersecting;
    if (!onScreen) {
      runtime.value?.stopEntrance();
      return;
    }
    if (pendingThreshold !== undefined) {
      runtime.value?.setThreshold(pendingThreshold);
      pendingThreshold = undefined;
    }
    if (state.value === 'poster' && !askFirst.value && !failed.value) {
      const go = () => onScreen && void start();
      if ('requestIdleCallback' in window) requestIdleCallback(go, { timeout: 2000 });
      else setTimeout(go, 200);
    }
  });
  io.observe(root.value!);
  const onHidden = () => {
    if (document.hidden) runtime.value?.stopEntrance();
  };
  document.addEventListener('visibilitychange', onHidden);
  cleanupMount = () => {
    io.disconnect();
    document.removeEventListener('visibilitychange', onHidden);
  };
});

onBeforeUnmount(() => {
  cleanupMount();
  teardown();
});
</script>

<template>
  <div
    ref="root"
    class="live"
    :data-scene="scene"
    :data-state="state"
    :tabindex="state === 'live' ? 0 : -1"
    role="group"
    :aria-label="label"
    @wheel.capture="onWheel"
    @pointerdown.capture="onPointerDown"
    @pointermove.capture="onPointerMove"
    @pointerup.capture="onPointerUp"
    @pointercancel.capture="onPointerCancel"
    @keydown="onKey"
  >
    <div ref="host" class="live-host" />
    <img
      class="live-poster"
      :class="{ gone: !covered && state === 'live' }"
      :src="withBase(SCENES[still].poster)"
      :alt="state === 'live' ? '' : info.posterAlt"
      draggable="false"
      :loading="linked ? 'lazy' : 'eager'"
      :fetchpriority="linked ? 'auto' : 'high'"
    />
    <button
      v-if="askFirst && state === 'poster' && !failed"
      type="button"
      class="live-start"
      @click="start"
    >
      Turn it in 3D <span>({{ megabytes }} MB)</span>
    </button>
    <button
      v-if="coarse && state === 'live' && !linked"
      type="button"
      class="live-turn"
      :aria-pressed="turning"
      @click="setTurning(!turning)"
    >
      {{ turning ? 'Done, scroll the page' : 'Turn the model' }}
    </button>
  </div>
</template>

<style scoped>
.live {
  position: relative;
  width: 100%;
  height: 100%;
  overflow: hidden;
  border-radius: 4px;
}
.live:focus-visible {
  outline: 2px solid var(--t-accent);
  outline-offset: 2px;
}
.live-host,
.live-poster {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
}
.live-host :deep(canvas) {
  display: block;
  width: 100%;
  height: 100%;
}
.live-poster {
  object-fit: contain;
  pointer-events: none;
  user-select: none;
  transition: opacity 0.35s ease-out;
}
.live-poster.gone {
  opacity: 0;
}
.live-start,
.live-turn {
  position: absolute;
  padding: 0.5rem 0.9rem;
  border-radius: 6px;
  border: 1px solid var(--t-border-strong);
  font-size: var(--t-size-note);
  color: var(--t-text);
  background: var(--t-bg);
}
.live-start {
  left: 50%;
  bottom: 1rem;
  transform: translateX(-50%);
}
.live-start span {
  color: var(--t-text-muted);
}
/* The corner the read-out under the model and the left/right mark leave free. */
.live-turn {
  top: 0.5rem;
  left: 0.5rem;
}
.live-start:hover,
.live-turn:hover {
  border-color: var(--t-accent);
}
.live-turn[aria-pressed='true'] {
  color: var(--t-accent-ink);
  background: var(--t-accent);
  border-color: var(--t-accent);
}
@media (prefers-reduced-motion: reduce) {
  .live-poster {
    transition: none;
  }
}
</style>
