// What the thread screen says (design §4.1, §4.2, §4.5), as plain data so
// the screen, the printout and the tests use the same words.
import type { ClosedReason, Thread, Turn } from "./read";

export const CLARIFY_TITLE = "MHAI needs more details to answer safely";
export const CANT_SHOW =
  "This part of the consultation can't be shown in this version of the app. Reload the page; if it stays, start a new consultation.";
export const RED_FLAG_CLOSED =
  "This consultation has a red-flag finding. Further answers would also need review: follow your hospital's escalation process.";
export const BUSY_NOTE = "MHAI is checking the previous answer";
export const SEND_ROOT_FIRST = "Send the question first";
export const CLARIFICATION_PENDING =
  "Answer the details MHAI asked for, or mark them Not available, before asking a follow-up.";
/** A consultation that has later turns this screen or printout couldn't load. */
/** Core 1.55.0: a turn whose text was deleted 24 hours after its answer. */
export const TEXT_DELETED = "Text deleted 24 hours after the answer";
export const LATER_MISSING =
  "This consultation has later questions that couldn't be loaded";

export const clock = (t: number) =>
  new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

/** "4 follow-ups left · open until 20:40". */
export function threadMeta(t: Pick<Thread, "followUpsLeft" | "closesAt">) {
  const n = t.followUpsLeft;
  return `${n === 1 ? "1 follow-up" : `${n} follow-ups`} left · open until ${clock(t.closesAt)}`;
}

/** Why a closed thread takes no more questions (red flags are separate). */
export function closedText(
  reason: ClosedReason | null,
  closesAt: number,
): string {
  switch (reason) {
    case "follow_up_limit":
      return "This consultation has used all its follow-up questions.";
    case "clarify_limit":
      return "MHAI has asked for details as many times as one consultation allows. Use your own clinical judgement, or start a new consultation.";
    case "expired":
      return `This consultation closed at ${clock(closesAt)}. A case changes over time, so further questions start a new consultation.`;
    case "route_unsupported":
      return "Follow-up questions aren't available with your hospital's current AI setup.";
    case "turned_off":
      return "Your hospital has switched follow-up questions off.";
    case "patient_unavailable":
      return "This consultation's patient is no longer available. Start a new consultation.";
    case "details_changed":
      return "The details requested have changed. Start a new consultation.";
    case "text_deleted":
      return "The text of this consultation was deleted 24 hours after the answer. Start a new consultation to ask more.";
    case "red_flag":
      return RED_FLAG_CLOSED;
    default:
      return "This consultation can't take more questions.";
  }
}

/** Answer numbers by query id: 1 for the first answered turn, and so on. */
export function answerNumbers(turns: readonly Turn[]): Map<string, number> {
  const out = new Map<string, number>();
  let n = 0;
  for (const t of turns) if (t.outcome === "answer") out.set(t.queryId, ++n);
  return out;
}

/**
 * "Asked after: answer 2" for a later turn, so a printout makes sense
 * without the screen; null for the first question, or when no answer came
 * before it (the details MHAI asked for at the start).
 */
export function askedAfter(turns: readonly Turn[], turn: Turn): string | null {
  if (turn.turnNo === 0) return null;
  const nums = answerNumbers(turns);
  let last: number | null = null;
  for (const t of turns) {
    if (t.turnNo >= turn.turnNo) break;
    last = nums.get(t.queryId) ?? last;
  }
  if (turn.kind === "clarification") return "Answers the request for details";
  return last === null ? null : `Asked after: answer ${last}`;
}

/**
 * The clinician's own words for a turn: the follow-up, or "Details added:
 * Weight (kg) 12 kg; Pregnancy status: Not pregnant" (catalogue wording).
 * A detail marked "Not available" is listed as such, by its label from the
 * request it answered; a code this app can't name is left out.
 */
export function turnWords(turns: readonly Turn[], turn: Turn): string {
  if (turn.textPurged) return TEXT_DELETED;
  if (turn.kind !== "clarification") return turn.question;
  const parent = [...turns].reverse().find((t) => t.turnNo < turn.turnNo);
  const labels = new Map(
    (parent?.clarification?.items ?? []).map((i) => [i.code, i.label]),
  );
  const parts = turn.added.map((a) => `${a.label}: ${a.text}`);
  for (const code of turn.unavailable) {
    const l = labels.get(code);
    if (l) parts.push(`${l}: not available`);
  }
  return parts.length > 0
    ? `Details added: ${parts.join("; ")}`
    : "Details added";
}
