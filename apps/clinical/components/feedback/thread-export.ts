// Print and export of a whole consultation (design §4.6): every turn in
// order, each answer through the same `toExportModel` as a single answer
// (its own banner and confidence; an escalated turn its "Possible
// assessment · not verified" eyebrow, the draft if there is one, and never
// a confidence level), and a request for details as the items asked and
// the clinician's answers. Nothing a model wrote is ever in a request.
import type { ClinicalResultOut } from "@/lib/api/contract";
import { toResultView } from "@/lib/result-view";
import type { Thread, Turn } from "@/lib/thread/read";
import {
  askedAfter,
  CANT_SHOW,
  CLARIFY_TITLE,
  turnWords,
} from "@/lib/thread/wording";
import { parseBody } from "../result/parse-body";
import { toExportModel, type ExportModel } from "./export-model";

export type ThreadExportTurn = {
  turnNo: number;
  /** "Asked after: answer 2"; null for the first question. */
  after: string | null;
  /** The clinician's own words for a later turn; null for the first question. */
  words: string | null;
} & (
  | { kind: "answer"; model: ExportModel }
  | {
      kind: "details";
      title: string;
      items: { label: string; answer: string }[];
    }
  | { kind: "note"; text: string }
);

/**
 * What the clinician answered for each requested item: the next
 * clarification turn's values (catalogue wording), "Not available", or
 * "Not answered".
 */
function detailsOf(
  thread: Thread,
  turn: Turn,
): (ThreadExportTurn & { kind: "details" }) | null {
  const items = turn.clarification?.items;
  if (!items) return null;
  const reply = thread.turns.find(
    (t) => t.kind === "clarification" && t.turnNo > turn.turnNo,
  );
  const answered = turn.clarification?.answered === true && reply;
  return {
    turnNo: turn.turnNo,
    after: null,
    words: null,
    kind: "details",
    title: CLARIFY_TITLE,
    items: items.map((i) => ({
      label: i.label,
      answer: !answered
        ? "Not answered"
        : reply.unavailable.includes(i.code)
          ? "Not available"
          : (reply.added.find((a) => a.code === i.code)?.text ??
            "Not answered"),
    })),
  };
}

/**
 * The thread as printed or copied, in order. `results` holds each answered
 * turn's own result, by query id; a turn still missing one is a note.
 */
export function toThreadExport(
  thread: Thread,
  results: ReadonlyMap<string, ClinicalResultOut>,
): ThreadExportTurn[] {
  return thread.turns.map((t) => {
    const head = {
      turnNo: t.turnNo,
      after: askedAfter(thread.turns, t),
      words: t.turnNo === 0 ? null : turnWords(thread.turns, t),
    };
    if (t.status === "queued" || t.status === "processing")
      return { ...head, kind: "note", text: "Still being answered." };
    if (t.status === "failed")
      return { ...head, kind: "note", text: "This couldn't be completed." };
    if (t.outcome === "answer") {
      const r = results.get(t.queryId);
      if (!r)
        return {
          ...head,
          kind: "note",
          text: "This answer couldn't be loaded.",
        };
      return {
        ...head,
        kind: "answer",
        model: toExportModel(
          toResultView(r),
          parseBody(r.response_text, r.citations, t.turnNo > 0),
        ),
      };
    }
    if (t.outcome === "needs_info") {
      const d = detailsOf(thread, t);
      return d ? { ...d, ...head } : { ...head, kind: "note", text: CANT_SHOW };
    }
    return { ...head, kind: "note", text: CANT_SHOW };
  });
}
