import { describe, expect, it } from "vitest";
import { FIXTURES } from "@/lib/api/fixtures";
import type { ClinicalResultOut } from "@/lib/api/contract";
import { readThread } from "@/lib/thread/read";
import {
  askedAfter,
  clock,
  closedText,
  threadMeta,
  turnWords,
} from "@/lib/thread/wording";
import { wireAsk, wireThread, wireTurn } from "@/tests/thread";
import { REVIEW_EYEBROW } from "./export-model";
import { toThreadExport } from "./thread-export";

const answered = (over: Record<string, unknown> = {}) =>
  wireAsk(1, ["weight_kg", "danger_signs_child", "pregnancy_status"], {
    clarification: {
      ...wireAsk(1, ["weight_kg", "danger_signs_child", "pregnancy_status"])
        .clarification,
      answered: true,
    },
    ...over,
  });

const thread = readThread(
  wireThread([
    wireTurn(0),
    answered(),
    wireTurn(2, {
      turn_kind: "clarification",
      question: "[details added]",
      added: [
        { code: "weight_kg", label: "Weight (kg)", text: "12 kg" },
        {
          code: "danger_signs_child",
          label: "General danger signs",
          text: "None of these",
        },
      ],
      unavailable: ["pregnancy_status"],
      decision: "ESCALATE",
      trust_band: null,
    }),
    wireTurn(3, {
      question: "And the dose for 14 kg?",
      status: "processing",
      outcome: null,
    }),
  ]),
)!;

const results = new Map<string, ClinicalResultOut>([
  ["root-1", { ...FIXTURES.high, query_id: "root-1" }],
  ["turn-2", { ...FIXTURES.review, query_id: "turn-2" }],
]);

describe("printing and exporting the whole consultation", () => {
  const out = toThreadExport(thread, results);

  it("keeps every turn, in order", () => {
    expect(out.map((t) => [t.turnNo, t.kind])).toEqual([
      [0, "answer"],
      [1, "details"],
      [2, "answer"],
      [3, "note"],
    ]);
  });

  it("keeps each answer's own banner and confidence", () => {
    const first = out[0]!;
    expect(first.kind === "answer" && first.model.confidence).not.toBeNull();
    expect(first.after).toBeNull();
  });

  it("T17: an escalated turn prints the banner, the not-verified eyebrow and its draft, never a confidence level", () => {
    const t = out[2]!;
    if (t.kind !== "answer") throw new Error("expected an answer");
    expect(t.model.banner?.title).toBe(
      "This result needs clinician review before any clinical action is taken",
    );
    expect(t.model.eyebrow).toBe(REVIEW_EYEBROW);
    expect(t.model.eyebrow).toBe("Possible assessment · not verified");
    expect(t.model.confidence).toBeNull();
    expect(t.model.summary.length).toBeGreaterThan(0);
  });

  it("prints a request for details as the items asked and the clinician's answers", () => {
    const t = out[1]!;
    if (t.kind !== "details") throw new Error("expected details");
    expect(t.title).toBe("MHAI needs more details to answer safely");
    expect(t.items).toEqual([
      { label: "Weight (kg)", answer: "12 kg" },
      { label: "General danger signs", answer: "None of these" },
      { label: "Pregnancy status", answer: "Not available" },
    ]);
    expect(t.after).toBe("Asked after: answer 1");
  });

  it("labels later turns with the clinician's own words", () => {
    expect(out[2]!.words).toBe(
      "Details added: Weight (kg): 12 kg; General danger signs: None of these; Pregnancy status: not available",
    );
    expect(out[2]!.after).toBe("Answers the request for details");
    expect(out[3]!.words).toBe("And the dose for 14 kg?");
    expect(out[3]!.after).toBe("Asked after: answer 2");
  });

  it("an unanswered request prints Not answered", () => {
    const open = readThread(wireThread([wireAsk(0, ["weight_kg"])]))!;
    const [t] = toThreadExport(open, new Map());
    expect(t!.kind === "details" && t!.items).toEqual([
      { label: "Weight (kg)", answer: "Not answered" },
    ]);
  });
});

describe("thread wording", () => {
  it("says what is left and until when", () => {
    const t = Date.parse("2026-12-02T20:40:00");
    expect(threadMeta({ followUpsLeft: 4, closesAt: t })).toBe(
      `4 follow-ups left · open until ${clock(t)}`,
    );
    expect(threadMeta({ followUpsLeft: 1, closesAt: 0 })).toMatch(
      /^1 follow-up left/,
    );
  });

  it("says why a consultation closed", () => {
    expect(closedText("follow_up_limit", 0)).toMatch(/used all its follow-up/);
    expect(closedText("red_flag", 0)).toMatch(/red-flag finding/);
    expect(closedText("unknown", 0)).toBe(
      "This consultation can't take more questions.",
    );
  });

  it("has no Asked after for the first question", () => {
    expect(askedAfter(thread.turns, thread.turns[0]!)).toBeNull();
    expect(turnWords(thread.turns, thread.turns[0]!)).toBe(
      "Synthetic first question",
    );
  });
});

describe("printing a follow-up that differs from the earlier answer", () => {
  const mark = (r: ClinicalResultOut): ClinicalResultOut => ({
    ...r,
    citations: r.citations.map((c, i) =>
      i === 0 ? { ...c, changed_from_earlier: true } : c,
    ),
  });
  const out = toThreadExport(
    thread,
    new Map<string, ClinicalResultOut>([
      ["root-1", mark({ ...FIXTURES.high, query_id: "root-1" })],
      ["turn-2", mark({ ...FIXTURES.review, query_id: "turn-2" })],
    ]),
  );
  const notes = (i: number) => {
    const t = out[i]!;
    if (t.kind !== "answer") throw new Error("expected an answer");
    return t.model.steps.map((s) => s.note);
  };

  it("carries the notice on the later turn's changed step", () => {
    expect(notes(2)).toEqual(["Differs from the earlier answer", null]);
  });

  it("never on the first question", () => {
    expect(notes(0).every((n) => n === null)).toBe(true);
  });
});
