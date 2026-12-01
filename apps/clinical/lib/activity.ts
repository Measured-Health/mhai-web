// Live progress while a clinician waits (core 1.50.0; mhai-multiagent
// docs/specs/2026-12-01-analysis-progress-design.md). The reply carries step
// names and counts only, never text of the answer. These readers accept the
// exact shapes and nothing else: anything unexpected, or an older core that
// doesn't send them, is null, and the screen stays as it was before.
import type { Activity, ActivityStep, Stage } from "./api/contract";

const STEPS: ReadonlySet<string> = new Set<ActivityStep>([
  "preparing",
  "finding_passages",
  "writing",
  "checking_claims",
  "rewriting_claim",
  "finishing",
]);
const MAX_CLAIMS = 200;
const MAX_AHEAD = 3;

const isInt = (v: unknown): v is number =>
  typeof v === "number" && Number.isInteger(v);

/** The activity of a processing question, or null. */
export function readActivity(status: unknown, raw: unknown): Activity | null {
  if (status !== "processing") return null;
  if (typeof raw !== "object" || raw === null || Array.isArray(raw))
    return null;
  const keys = Object.keys(raw).sort().join(",");
  if (keys !== "done,step,total") return null;
  const { step, done, total } = raw as Record<string, unknown>;
  if (typeof step !== "string" || !STEPS.has(step)) return null;
  const a: Activity = { step: step as ActivityStep, done: null, total: null };
  if (done === null && total === null) return a;
  if (
    step === "checking_claims" &&
    isInt(done) &&
    isInt(total) &&
    total >= 1 &&
    total <= MAX_CLAIMS &&
    done >= 0 &&
    done <= total
  )
    return { ...a, done, total };
  // Counts that don't fit: not a shape core sends. Fail closed.
  return null;
}

/** Questions ahead of a queued one (0–3, 3 meaning 3 or more), or null. */
export function readQueueAhead(status: unknown, raw: unknown): number | null {
  if (status !== "queued") return null;
  return isInt(raw) && raw >= 0 && raw <= MAX_AHEAD ? raw : null;
}

/** The step list's stage for an activity step. */
export const STAGE_FOR: Record<ActivityStep, Stage> = {
  preparing: "pii_masking",
  finding_passages: "retrieval",
  writing: "generation",
  checking_claims: "nli_verification",
  rewriting_claim: "hga_verification",
  finishing: "decision",
};

const STEP_LINE: Record<ActivityStep, string> = {
  preparing: "Getting your question ready…",
  finding_passages: "Finding guideline passages…",
  writing: "Writing the answer…",
  checking_claims: "Checking the answer against the guidelines…",
  rewriting_claim: "Rewriting a claim that didn't check out…",
  finishing: "Finishing up…",
};

function queueLine(ahead: number): string {
  if (ahead === 0) return "Your question is next.";
  if (ahead === 1) return "1 question ahead of yours.";
  if (ahead >= MAX_AHEAD) return "3 or more questions ahead of yours.";
  return `${ahead} questions ahead of yours.`;
}

/** The plain sentence under the heading, or null for today's screen. */
export function waitingLine(
  activity: Activity | null,
  queueAhead: number | null,
): string | null {
  if (activity) {
    if (
      activity.step === "checking_claims" &&
      activity.done !== null &&
      activity.total !== null
    )
      return `Checking ${activity.done} of ${activity.total} claims against the guidelines…`;
    return STEP_LINE[activity.step];
  }
  if (queueAhead !== null) return queueLine(queueAhead);
  return null;
}

/**
 * What a screen reader hears: the step or the queue place, never each claim
 * count, so it changes only when the step or the place in the queue does.
 */
export function waitingAnnouncement(
  activity: Activity | null,
  queueAhead: number | null,
): string | null {
  if (activity) return STEP_LINE[activity.step].replace(/…$/, "");
  if (queueAhead !== null) return queueLine(queueAhead).replace(/\.$/, "");
  return null;
}

/** A key that changes whenever the server reports any movement. */
export function movementKey(
  activity: Activity | null,
  queueAhead: number | null,
): string {
  if (activity)
    return `a:${activity.step}:${activity.done ?? "-"}:${activity.total ?? "-"}`;
  if (queueAhead !== null) return `q:${queueAhead}`;
  return "";
}
