import type { Activity, Stage } from "@/lib/api/contract";
import { STAGE_FOR, waitingAnnouncement, waitingLine } from "@/lib/activity";
import { STAGES, stageIndex } from "@/lib/labels";
import { EcgLine } from "./ecg-line";
import { StageList } from "./stage-list";

// Shows total elapsed time only. The API gives no per-stage timings (spec §10, item 12).
// Core 1.50.0 adds live activity and the queue place: step names and counts
// only (never answer text), already checked by lib/activity.ts's readers.
export function ProcessingView({
  stage: reported,
  progress,
  elapsedMs,
  activity = null,
  queueAhead = null,
}: {
  stage: Stage | null;
  progress: number;
  elapsedMs: number;
  activity?: Activity | null;
  queueAhead?: number | null;
}) {
  // The step list follows the live step when there is one.
  const stage = activity ? STAGE_FOR[activity.step] : reported;
  const line = waitingLine(activity, queueAhead);
  const heard = waitingAnnouncement(activity, queueAhead);
  const pct = Number.isFinite(progress)
    ? Math.min(100, Math.max(0, Math.round(progress * 100)))
    : 0;
  const idx = stageIndex(stage);
  const step = idx + 1;
  const seconds = Number.isFinite(elapsedMs)
    ? Math.max(0, elapsedMs) / 1000
    : 0;
  return (
    <section className="card-v3 mx-auto mt-5 max-w-[540px] p-6 text-center">
      {/* Only the step change is announced; the ticking time and percent stay out of the live region. */}
      {/* The claim counts are seen, never announced: the status changes only with the step or the queue place. */}
      <p role="status" aria-live="polite" className="sr-only">
        {heard ?? `Step ${step} of ${STAGES.length}: ${STAGES[idx].label}`}
      </p>
      <EcgLine />
      <h2 className="font-display text-[34px] font-black leading-none">
        Analysing your question
      </h2>
      <p className="mb-[18px] mt-1 text-ink-2">
        Running clinical safety checks.
      </p>
      {line && (
        <p
          data-testid="waiting-line"
          className="-mt-2 mb-[18px] font-semibold text-ink"
        >
          {line}
        </p>
      )}
      <StageList stage={stage} />
      <div
        role="progressbar"
        aria-label="Analysis progress"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct}
        className="mt-[18px] h-1.5 overflow-hidden rounded-full bg-lilac"
      >
        <i
          className="block h-full rounded-full bg-gradient-to-r from-mint to-mint-2 transition-[width] duration-[var(--t-slow)] ease-[var(--e-out)]"
          style={{ width: `${pct}%` }}
        />
      </div>
      <div className="mt-1.5 flex justify-between text-xs text-ink-3">
        <span>
          Step {step} of {STAGES.length}
        </span>
        <span className="font-mono tabular">{seconds.toFixed(1)} s</span>
      </div>
    </section>
  );
}
