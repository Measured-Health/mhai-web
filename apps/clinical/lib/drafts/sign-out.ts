/**
 * What the draft provider does when the session ends, called by the auth
 * provider before it ends the session (so the session still works for it),
 * like the waiting approvals (lib/review/pending-approvals.ts):
 *
 * - idle: one last save of what is still unsaved;
 * - manual: the draft is deleted (the person chose to leave);
 * - expired: nothing can be sent; what is unsaved is dropped from memory.
 *
 * Either way the provider forgets everything it held in memory at once, so
 * the next person at this computer starts afresh.
 */
export type DraftEnd = "idle" | "manual" | "expired";
type Handler = (why: DraftEnd) => Promise<void>;

let handler: Handler | null = null;

/** Sets the handler; returns the function that removes it. */
export function registerDraftSignOut(h: Handler): () => void {
  handler = h;
  return () => {
    if (handler === h) handler = null;
  };
}

/** Runs the handler; never waits more than `timeoutMs`. */
export async function draftBeforeSignOut(
  why: DraftEnd,
  timeoutMs = 3_000,
): Promise<void> {
  if (!handler) return;
  const run = handler(why).catch(() => {});
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<void>((r) => (timer = setTimeout(r, timeoutMs)));
  await Promise.race([run, late]);
  clearTimeout(timer);
}

let flusher: (() => void) | null = null;

/** The provider's "save what is unsaved now" (the idle warning calls it). */
export function registerDraftFlush(f: () => void): () => void {
  flusher = f;
  return () => {
    if (flusher === f) flusher = null;
  };
}

/** Saves what is unsaved now, while the session is still valid. */
export const flushDraftNow = () => flusher?.();
