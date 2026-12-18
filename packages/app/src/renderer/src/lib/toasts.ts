/**
 * Error toasts (§8: the app has to say something when a file will not open).
 *
 * The codes are protocol `ErrorCode` (§6.5): `parse` | `unsupported` | `io` | `oom` | `cancelled` |
 * `panic`. `cancelled` is never a toast — the user asked for it, and the load card already says so.
 */

export type ToastTone = 'error' | 'warn' | 'info';

export interface Toast {
  id: number;
  tone: ToastTone;
  title: string;
  detail: string;
  at: number;
}

/** At most this many at once; the oldest fall off the top. */
export const MAX_TOASTS = 4;

const TITLES: Record<string, string> = {
  parse: 'Could not parse the file',
  unsupported: 'Unsupported file',
  io: 'Could not read the file',
  oom: 'Out of memory',
  panic: 'The loader crashed',
  // `reportError` from a layer's worker call: the file is open, and a layer could not update.
  TENSOR: 'Could not update the layer',
};

/** The human title for a protocol `ErrorCode`, falling back to the code itself. */
export function titleForCode(code: string): string {
  return TITLES[code] ?? `Load failed (${code})`;
}

/**
 * A failed load's message as the user reads it. A worker error arrives as `<op>: <code>: <text>`
 * (`ComputeError` adds the op, `tvx_core::Error`'s `Display` the code); the toast title already
 * names the code, so the detail starts at the text — "two-file NIfTI (.hdr/.img)…", not
 * "loadVolume: unsupported: two-file NIfTI…".
 */
export function loadErrorText(message: string, op?: string, code?: string): string {
  let text = message;
  if (op !== undefined && text.startsWith(`${op}: `)) text = text.slice(op.length + 2);
  const label = code === 'oom' ? 'out of memory' : code;
  if (label !== undefined && text.startsWith(`${label}: `)) text = text.slice(label.length + 2);
  return text;
}

/** `cancelled` is the user's own doing — the load card reports it, a toast would be nagging. */
export function isToastWorthy(code: string): boolean {
  return code !== 'cancelled';
}

export function pushToast(toasts: readonly Toast[], toast: Toast, max = MAX_TOASTS): Toast[] {
  return [...toasts, toast].slice(-max);
}

export function dismissToast(toasts: readonly Toast[], id: number): Toast[] {
  return toasts.filter((t) => t.id !== id);
}

/** Errors stay until dismissed; anything softer ages out. */
export const TOAST_TTL_MS = 8000;

export function pruneToasts(toasts: readonly Toast[], now: number, ttlMs = TOAST_TTL_MS): Toast[] {
  return toasts.filter((t) => t.tone === 'error' || now - t.at < ttlMs);
}
