"use client";
import type { CorrectionOut } from "@/lib/api/contract";
import { OriginalChip } from "../corrections/chips";
import { Button } from "@mhai/ui/button";
import { Dialog } from "@mhai/ui/dialog";
import { readEarlierTurns, TURN_KIND_LABEL } from "@/lib/thread/read";

const SEX = {
  female: "female",
  male: "male",
  other: "other",
  unknown: "sex not given",
} as const;
const URGENCY = {
  routine: "Routine",
  urgent: "Urgent",
  emergency: "Emergency",
} as const;
const H =
  "mb-1.5 mt-4 text-[11px] font-semibold uppercase tracking-[.1em] text-ink-3";

/** Read only (R7): built from the correction, because the reviewer can't open /c/{id}. */
export function ConsultationDialog({
  c,
  mine,
  open,
  onClose,
}: {
  c: CorrectionOut;
  mine: boolean;
  open: boolean;
  onClose(): void;
}) {
  const q = c.consultation;
  // Interactive consultations (core 1.51.0): the masked turns before the
  // corrected one, so it is judged in the context it was given. Only this
  // consultation's, as core sends them; anything malformed is left out.
  const earlier = readEarlierTurns(q.earlier_turns, q.turn_no);
  const laterTurn =
    typeof q.turn_no === "number" &&
    Number.isInteger(q.turn_no) &&
    q.turn_no > 0;
  return (
    <Dialog open={open} onClose={onClose} title="The consultation">
      {open && (
        <>
          <p className="text-[13px] text-ink-3">
            {mine ? "Your consultation, as you asked it." : "Read only."}
          </p>
          <div className="max-h-[60vh] overflow-auto text-[14px] [overflow-wrap:anywhere]">
            {earlier.length > 0 && (
              <>
                <h3 className={H}>Earlier in this consultation</h3>
                <ol className="space-y-2 text-[13.5px]">
                  {earlier.map((e) => (
                    <li
                      key={e.turnNo}
                      className="rounded-[10px] bg-bg px-3 py-2"
                    >
                      <p className="text-[11.5px] font-semibold text-ink-3">
                        {TURN_KIND_LABEL[e.kind]}
                      </p>
                      <p className="whitespace-pre-line text-ink-2">
                        {e.maskedQuestion ?? "Not stored"}
                      </p>
                    </li>
                  ))}
                </ol>
              </>
            )}
            <h3 className={H}>
              {laterTurn
                ? q.turn_kind === "clarification"
                  ? "The corrected answer, after details were added"
                  : "The corrected answer's follow-up"
                : "As asked"}
            </h3>
            <dl className="grid grid-cols-[96px_minmax(0,1fr)] gap-y-1.5 text-[13.5px]">
              <dt className="text-ink-3">Patient</dt>
              <dd>
                {q.age} years, {SEX[q.sex]}
              </dd>
              <dt className="text-ink-3">Symptoms</dt>
              <dd>{q.symptoms.join(", ") || "None given"}</dd>
              <dt className="text-ink-3">Urgency</dt>
              <dd>{URGENCY[q.urgency]}</dd>
              {q.specialty && (
                <>
                  <dt className="text-ink-3">Specialty</dt>
                  <dd>{q.specialty}</dd>
                </>
              )}
            </dl>
            <p className="mt-2 whitespace-pre-line">{q.clinical_question}</p>
            <h3 className={H}>What the system said</h3>
            <OriginalChip original={c.original} prefix="Original: " />
            {c.original.diagnosis && (
              <p className="mt-2 font-semibold">{c.original.diagnosis}</p>
            )}
            <p className="mt-1 whitespace-pre-line text-ink-2">
              {c.original.response_text}
            </p>
          </div>
          <div className="mt-4 flex justify-end">
            <Button variant="ghost" onClick={onClose}>
              Close
            </Button>
          </div>
        </>
      )}
    </Dialog>
  );
}
