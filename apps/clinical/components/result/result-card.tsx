"use client";
import { useId, useState, type ReactNode } from "react";
import { ChevronDown, ChevronUp, Copy, Pencil } from "lucide-react";
import { sourceStatus } from "@/lib/labels";
import {
  DIFFERS_FROM_EARLIER,
  TEXT_DELETED_NOTE,
  type ResultView,
} from "@/lib/result-view";
import { REDUCED_ACCURACY, REVIEW_EYEBROW } from "../feedback/export-model";
import { Banner } from "@mhai/ui/banner";
import { Button } from "@mhai/ui/button";
import { ConfidencePill } from "../ui/confidence-pill";
import { useToast } from "@mhai/ui/toast";
import { CitationTag } from "./citation-tag";
import type { ParsedBody, ParsedStep } from "./parse-body";
import { ResultBanner } from "./result-banner";

export const SHOW_DRAFT = "Show the unverified draft";
export const COLLAPSED_DRAFT_NOTE =
  "MHAI's draft answer wasn't verified, so it is closed. Open it only as a possible assessment to check against your own judgement.";
export const HIDDEN_DRAFT_NOTE =
  "No assessment is shown for this question. Use your own clinical judgement and your hospital's usual process.";

export function ResultCard({
  view,
  parsed,
  actions,
  feedback,
  onEdit,
}: {
  view: ResultView;
  parsed: ParsedBody;
  actions?: ReactNode;
  feedback?: ReactNode;
  /** "Edit and resend": the form, pre-filled with what was entered. */
  onEdit?: () => void;
}) {
  const toast = useToast();
  // An escalated answer's draft starts closed (owner's decision, 1 Dec).
  const [open, setOpen] = useState(false);
  const draftId = useId();
  const review = view.kind === "review";
  const icd10 = view.icd10;
  // Safety rule: a result that needs review never shows a confidence level.
  const confidence = review ? null : view.confidence;
  const hasBody = parsed.summary !== "" || parsed.steps.length > 0;
  const n = view.sources.length;
  const draftPart = (
    <>
      {(review || icd10 || confidence || view.generatedBy) && (
        <div className="flex flex-wrap items-center gap-2.5">
          {review && (
            <span className="text-[11px] font-semibold uppercase tracking-[.1em] text-bad">
              {REVIEW_EYEBROW}
            </span>
          )}
          {icd10 && (
            <button
              type="button"
              title={`ICD-10 diagnosis code: ${view.title}. Click to copy.`}
              aria-label={`ICD-10 ${icd10}, copy`}
              onClick={() => {
                const fail = () =>
                  toast.show({ title: "Couldn't copy the code", ms: 1800 });
                if (!navigator.clipboard) return fail();
                navigator.clipboard
                  .writeText(icd10)
                  .then(
                    () => toast.show({ title: "ICD-10 code copied", ms: 1800 }),
                    fail,
                  );
              }}
              className="inline-flex min-h-11 items-center gap-1.5 rounded-full bg-lilac px-2.5 py-1 font-mono text-[11px] text-bloom md:min-h-0"
            >
              ICD-10 · {icd10}
              <Copy aria-hidden className="size-3 opacity-60" />
            </button>
          )}
          {view.generatedBy && (
            <span className="inline-flex items-center rounded-full border border-line px-2.5 py-1 text-[11px] text-ink-2">
              {view.generatedBy.label}
            </span>
          )}
          {confidence && (
            <span className="ml-auto">
              <ConfidencePill {...confidence} />
            </span>
          )}
        </div>
      )}
      <h2
        className={`mb-2 mt-2.5 font-display text-[38px] font-black leading-[.95] ${review ? "text-ink-2" : ""}`}
      >
        {view.title}
      </h2>
      {!hasBody && (
        <p className="text-[14.5px] leading-[1.75] text-ink-3">
          {review
            ? "No written answer is shown: the system couldn't back one with enough evidence to stand behind it. Use your own clinical judgement and your hospital's usual process."
            : "The written assessment isn't available for this result."}
        </p>
      )}
      {parsed.summary && (
        <p className="text-[14.5px] leading-[1.75] text-ink-2">
          {parsed.summary}
          {parsed.summaryCitations.map((c, i) => (
            <CitationTag key={i} c={c} />
          ))}
        </p>
      )}
      {parsed.steps.length > 0 && (
        <section className="mt-[18px]">
          <h3 className="mb-2 text-xs font-semibold uppercase tracking-[.08em] text-ink-3">
            Recommended next steps
          </h3>
          {parsed.steps.some((s) => s.group) ? (
            <StepGroups steps={parsed.steps} />
          ) : (
            <ul className="list-disc space-y-1 pl-[18px] text-[14.5px] leading-[1.75] text-ink-2">
              {parsed.steps.map((s, i) => (
                <StepItem key={i} step={s} />
              ))}
            </ul>
          )}
        </section>
      )}
    </>
  );
  return (
    <div className="reveal mx-auto max-w-[700px]">
      <ResultBanner view={view} />
      {view.reducedAccuracy && (
        <div className="mb-3.5">
          <Banner tone="info" title={REDUCED_ACCURACY.title}>
            {REDUCED_ACCURACY.body}
          </Banner>
        </div>
      )}
      <article className="card-v3 px-5 py-6 md:px-[26px]">
        {view.draft === "hidden" ? (
          <>
            <h2 className="mb-2 mt-2.5 font-display text-[38px] font-black leading-[.95] text-ink-2">
              {view.title}
            </h2>
            <p className="text-[14.5px] leading-[1.75] text-ink-3">
              {view.textPurged ? TEXT_DELETED_NOTE : HIDDEN_DRAFT_NOTE}
            </p>
          </>
        ) : view.draft === "collapsed" ? (
          <>
            <p className="text-[14.5px] leading-[1.75] text-ink-3">
              {COLLAPSED_DRAFT_NOTE}
            </p>
            <button
              type="button"
              aria-expanded={open}
              aria-controls={draftId}
              onClick={() => setOpen((o) => !o)}
              className="mt-3 inline-flex min-h-11 items-center gap-1.5 rounded-full border border-line bg-white px-3.5 text-[13px] font-semibold text-ink-2 md:min-h-9"
            >
              {open ? (
                <ChevronUp aria-hidden className="size-4" />
              ) : (
                <ChevronDown aria-hidden className="size-4" />
              )}
              {open ? "Hide the unverified draft" : SHOW_DRAFT}
            </button>
            {open && (
              <div
                id={draftId}
                className="mt-4 rounded-[14px] border border-dashed border-line px-4 py-3"
              >
                {draftPart}
              </div>
            )}
          </>
        ) : (
          draftPart
        )}
        {actions && (
          <div className="mt-[22px] flex flex-wrap items-center gap-2 border-t border-line pt-[18px]">
            {actions}
          </div>
        )}
        {feedback}
        {onEdit && (
          <p className="mt-4 flex flex-wrap items-center gap-2 text-[13px] text-ink-3">
            Entered something wrong?
            <Button type="button" size="sm" variant="soft" onClick={onEdit}>
              <Pencil aria-hidden className="size-4" />
              Edit and resend
            </Button>
          </p>
        )}
        <p className="mt-3 flex gap-3.5 font-mono text-[11.5px] text-ink-3">
          <span>Completed in {view.seconds} s</span>
          {n > 0 && <span>{n === 1 ? "1 source" : `${n} sources`}</span>}
        </p>
        {view.generatedBy?.notice && (
          <p className="mt-1 text-[11.5px] text-ink-3">
            {view.generatedBy.notice}
          </p>
        )}
      </article>
      <p className="mt-4 text-center text-[11.5px] text-ink-3">
        Decision support only. Final clinical judgement rests with the treating
        clinician.
        {review &&
          " No confidence level is shown for results that need review."}
      </p>
    </div>
  );
}

/**
 * One step: struck through when a check removed it, then its checks, then
 * "Differs from the earlier answer" on a follow-up's changed step.
 */
function StepItem({ step }: { step: ParsedStep }) {
  const removed = step.citations.some(
    (c) => sourceStatus(c.action) === "removed",
  );
  return (
    <li>
      {removed ? <s className="decoration-bad">{step.text}</s> : step.text}
      {step.citations.map((c, i) => (
        <CitationTag key={i} c={c} />
      ))}
      {/* A neutral notice, not a warning: it blocks nothing (design §7.8). */}
      {step.differs && !removed && (
        <span className="ml-1 inline-flex items-center whitespace-nowrap rounded-[7px] border border-line px-2 py-0.5 align-middle text-[11px] font-medium text-ink-2">
          {DIFFERS_FROM_EARLIER}
        </span>
      )}
    </li>
  );
}

/**
 * The step-by-step format: steps numbered through, under a heading each
 * time the kind of step changes (Assess, Manage, ...).
 */
function StepGroups({ steps }: { steps: ParsedStep[] }) {
  const runs: { group: string | null; start: number; steps: ParsedStep[] }[] =
    [];
  steps.forEach((s, i) => {
    const last = runs[runs.length - 1];
    if (last && last.group === s.group) last.steps.push(s);
    else runs.push({ group: s.group, start: i + 1, steps: [s] });
  });
  return (
    <div className="space-y-3">
      {runs.map((r) => (
        <div key={r.start}>
          {r.group && (
            <h4 className="mb-1 text-[13px] font-semibold text-ink">
              {r.group}
            </h4>
          )}
          <ol
            start={r.start}
            className="list-decimal space-y-1 pl-[22px] text-[14.5px] leading-[1.75] text-ink-2"
          >
            {r.steps.map((s, i) => (
              <StepItem key={i} step={s} />
            ))}
          </ol>
        </div>
      ))}
    </div>
  );
}
