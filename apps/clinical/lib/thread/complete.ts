// Is the consultation on screen (or on paper) the whole consultation? A
// thread is shown or printed only when every turn this session knows of is
// in it and readable. Later turns never go missing silently: the screen
// says so and print refuses (review of #154).
import type { Thread } from "./read";

/**
 * - `whole`: every known turn is here (or the feature is off and no later
 *   turn is known: today's single answer).
 * - `missing`: later turns exist that couldn't be loaded or read.
 * - `unknown`: the thread couldn't be read at all, so whether later turns
 *   exist can't be told (core answers 404 when the feature is off, so a
 *   failure means it is on).
 * - `pending`: still loading.
 */
export type Completeness = "whole" | "missing" | "unknown" | "pending";

/**
 * The highest turn number known to exist: from this session (a sent turn's
 * `turn_no`, an earlier read of the thread) and from `GET /queries/{id}` of
 * the page's own id (`turn_no`; a `thread_id` other than the id means the id
 * is itself a later turn).
 */
export function knownLastTurn(
  id: string,
  session: number | undefined,
  status: { threadId?: string | null; turnNo?: number | null },
): number {
  let n = Number.isInteger(session) ? (session as number) : 0;
  if (Number.isInteger(status.turnNo)) n = Math.max(n, status.turnNo as number);
  if (typeof status.threadId === "string" && status.threadId !== id)
    n = Math.max(n, 1);
  return n;
}

export function completeness(
  th: {
    thread: Thread | null;
    unavailable: boolean;
    failed: boolean;
    /** A read under way: a turn just sent isn't in the old copy yet. */
    fetching?: boolean;
  },
  known: number,
): Completeness {
  if (th.thread) {
    const last = th.thread.turns[th.thread.turns.length - 1]?.turnNo ?? 0;
    if (th.thread.incomplete) return "missing";
    if (last >= known) return "whole";
    return th.fetching ? "pending" : "missing";
  }
  if (th.fetching) return "pending";
  if (th.unavailable) return known > 0 ? "missing" : "whole";
  if (th.failed) return known > 0 ? "missing" : "unknown";
  return "pending";
}
