// Interactive consultations (core OpenAPI 1.51.0, mhai-multiagent #339;
// design docs/specs/2026-12-01-interactive-consultations-design.md §6).
// The wire shapes, as core sends and takes them. Replies are never used
// directly: read them through lib/thread/read.ts, which fails closed.

/**
 * A clarification answer's value, as the code's `input` says: `number` a
 * JSON number; `age` `{value, unit}`; `choice` `{value, <extra.key>?}`;
 * `checklist` a list of choice values, or `[none.value]`; `fields`
 * `{key: number | choice value}` with at least `min_filled`.
 */
export type ClarificationValue =
  number | string[] | { [key: string]: number | string };

/** `POST /queries/{id}/turns` (oneOf by kind). */
export type TurnCreateIn =
  | { kind: "follow_up"; question: string }
  | {
      kind: "clarification";
      clarification_id: string;
      /** Code → value; at most 3. */
      answers: Record<string, ClarificationValue>;
      /** Codes answered "Not available"; at most 3. */
      unavailable: string[];
    };

/** The 202 of `POST /queries/{id}/turns`. */
export interface TurnCreated {
  query_id: string;
  thread_id: string;
  turn_no: number;
  status: "queued";
}

/** `GET /queries/{id}/thread`, as core sends it (unchecked). */
export interface ThreadOutWire {
  thread_id: string;
  closes_at: string;
  state: string;
  closed_reason: string | null;
  follow_ups_left: number;
  clarifications_left: number;
  limits: {
    follow_ups: number;
    clarify_rounds: number;
    open_hours: number;
    max_question: number;
  };
  turns: unknown[];
}

/** `POST /clarifications/{id}/rating`. */
export type ClarificationRating = "needed" | "not_needed";
