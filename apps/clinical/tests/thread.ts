// Synthetic interactive-consultation replies (core OpenAPI 1.51.0) for
// tests: a thread as core sends it, built turn by turn.
import {
  CATALOGUE_ITEMS,
  type CatalogueCode,
} from "@/lib/api/clarify-fixtures";

export const T0 = "2026-12-02T09:00:00Z";
export const at = (min: number) =>
  new Date(Date.parse(T0) + min * 60_000).toISOString();

/** A reply as core sends it: loosely typed, so tests can bend any field. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Wire = Record<string, any>;

export function wireTurn(n: number, over: Wire = {}): Wire {
  return {
    query_id: n === 0 ? "root-1" : `turn-${n}`,
    turn_no: n,
    turn_kind: n === 0 ? "question" : "follow_up",
    status: "completed",
    outcome: "answer",
    question: n === 0 ? "Synthetic first question" : `Synthetic follow-up ${n}`,
    added: [],
    unavailable: [],
    decision: "PASS",
    trust_band: "high",
    response_available: true,
    red_flag: false,
    clarification: null,
    created_at: at(n),
    ...over,
  };
}

/** A turn that asked for details, with the catalogue's own items. */
export function wireAsk(
  n: number,
  codes: CatalogueCode[],
  over: Wire = {},
): Wire {
  return wireTurn(n, {
    outcome: "needs_info",
    decision: null,
    trust_band: null,
    response_available: false,
    clarification: {
      id: `0f0f0f0f-0f0f-4f0f-8f0f-00000000000${n}`,
      codes: codes.map((c) => structuredClone(CATALOGUE_ITEMS[c])),
      catalogue_version: "1.0.0",
      answered: false,
      rating: null,
    },
    ...over,
  });
}

export function wireThread(turns: Wire[], over: Wire = {}): Wire {
  return {
    thread_id: "root-1",
    closes_at: at(12 * 60),
    state: "open",
    closed_reason: null,
    follow_ups_left: 4,
    clarifications_left: 2,
    limits: {
      follow_ups: 5,
      clarify_rounds: 2,
      open_hours: 12,
      max_question: 1000,
      turns_per_hour: 30,
    },
    turns,
    ...over,
  };
}
