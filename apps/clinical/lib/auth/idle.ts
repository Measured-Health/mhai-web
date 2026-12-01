/**
 * The idle sign-out: the hospital admin's "Sign out after inactivity"
 * (core's `idle_timeout_minutes`: 5, 10, 15, 30, 60 or 120 minutes). The
 * screen warns before it and signs out at it; the BFF ends the session at
 * it too (lib/server/session.ts), and core at its next refresh.
 */

/** When core doesn't say (an older reply): core's default for a hospital. */
export const DEFAULT_IDLE_MINUTES = 30;
/** The longest a hospital admin can choose (core's limits). */
export const MAX_IDLE_MINUTES = 120;
/** How long before the sign-out the warning shows. */
export const IDLE_WARNING_MS = 120_000;

/** Whole minutes from 1 to MAX_IDLE_MINUTES; anything else is the default. */
export function idleMinutesOf(v: unknown): number {
  return typeof v === "number" &&
    Number.isInteger(v) &&
    v >= 1 &&
    v <= MAX_IDLE_MINUTES
    ? v
    : DEFAULT_IDLE_MINUTES;
}

/** The warning and the sign-out for this many idle minutes. */
export function idleTiming(minutes: unknown): {
  warnAfterMs: number;
  signOutAfterMs: number;
} {
  const signOutAfterMs = idleMinutesOf(minutes) * 60_000;
  return {
    signOutAfterMs,
    warnAfterMs: Math.max(signOutAfterMs - IDLE_WARNING_MS, signOutAfterMs / 2),
  };
}
