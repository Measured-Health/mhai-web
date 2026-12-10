import { describe, expect, it } from "vitest";
import { CATALOGUE_ITEMS } from "@/lib/api/clarify-fixtures";
import { wireAsk, wireThread, wireTurn } from "@/tests/thread";
import { readEarlierTurns, readInput, readOutcome, readThread } from "./read";
import { closedText, TEXT_DELETED, turnWords } from "./wording";

describe("readThread (fail closed)", () => {
  it("reads a thread core 1.51.0 sends", () => {
    const t = readThread(
      wireThread([
        wireTurn(0),
        wireTurn(1, { decision: "ESCALATE", trust_band: null }),
      ]),
    );
    expect(t).not.toBeNull();
    expect(t!.state).toBe("open");
    expect(t!.followUpsLeft).toBe(4);
    expect(
      t!.turns.map((x) => [x.turnNo, x.kind, x.outcome, x.decision]),
    ).toEqual([
      [0, "question", "answer", "PASS"],
      [1, "follow_up", "answer", "ESCALATE"],
    ]);
  });

  it.each([
    ["not an object", null],
    ["no turns", wireThread([])],
    ["a bad closes_at", wireThread([wireTurn(0)], { closes_at: "tomorrow" })],
    ["a negative count", wireThread([wireTurn(0)], { follow_ups_left: -1 })],
    [
      "a count as text",
      wireThread([wireTurn(0)], { clarifications_left: "2" }),
    ],
    ["turns out of order", wireThread([wireTurn(0), wireTurn(2), wireTurn(1)])],
    [
      "a root of another thread",
      wireThread([wireTurn(0, { query_id: "other" })]),
    ],
    ["a root that isn't the first question", wireThread([wireTurn(1)])],
    ["an id with a slash", wireThread([wireTurn(0)], { thread_id: "a/b" })],
  ])("is null for %s", (_n, raw) => {
    expect(readThread(raw)).toBeNull();
  });

  it("does not show a turn of a kind it doesn't know", () => {
    const t = readThread(
      wireThread([
        wireTurn(0),
        wireTurn(1, { turn_kind: "chat" }),
        wireTurn(2),
      ]),
    )!;
    expect(t.turns.map((x) => x.turnNo)).toEqual([0, 2]);
    // ...and says the thread shown isn't the whole consultation.
    expect(t.incomplete).toBe(true);
  });

  it("is whole only when every turn was read and the numbers run on", () => {
    expect(readThread(wireThread([wireTurn(0), wireTurn(1)]))!.incomplete).toBe(
      false,
    );
    // A turn left out by core (a gap), or a turn this app can't read.
    expect(readThread(wireThread([wireTurn(0), wireTurn(2)]))!.incomplete).toBe(
      true,
    );
    expect(
      readThread(
        wireThread([wireTurn(0), wireTurn(1, { created_at: "yesterday" })]),
      )!.incomplete,
    ).toBe(true);
  });

  it.each(["patient_unavailable", "details_changed"])(
    "reads the closed reason %s (core 1.51.0, after review)",
    (reason) => {
      expect(
        readThread(
          wireThread([wireTurn(0)], { state: "closed", closed_reason: reason }),
        )!.closedReason,
      ).toBe(reason);
    },
  );

  it("reads an unknown outcome as unknown, an unknown status as failed", () => {
    const t = readThread(
      wireThread([
        wireTurn(0),
        wireTurn(1, { outcome: "suggestion" }),
        wireTurn(2, { status: "thinking" }),
      ]),
    )!;
    expect(t.turns[1]!.outcome).toBe("unknown");
    expect(t.turns[1]!.decision).toBeNull();
    expect(t.turns[2]!.status).toBe("failed");
  });

  it("reads an unknown state as closed, and an unknown reason as unknown", () => {
    expect(
      readThread(wireThread([wireTurn(0)], { state: "paused" }))!.state,
    ).toBe("closed");
    const t = readThread(
      wireThread([wireTurn(0)], { state: "closed", closed_reason: "tired" }),
    )!;
    expect(t.closedReason).toBe("unknown");
    expect(
      readThread(
        wireThread([wireTurn(0)], {
          state: "closed",
          closed_reason: "red_flag",
        }),
      )!.closedReason,
    ).toBe("red_flag");
  });

  it("never takes a question limit above 1,000", () => {
    const t = readThread(
      wireThread([wireTurn(0)], {
        limits: {
          follow_ups: 5,
          clarify_rounds: 2,
          open_hours: 12,
          max_question: 50_000,
        },
      }),
    )!;
    expect(t.maxQuestion).toBe(1000);
  });

  it.each([
    [30, 30],
    [undefined, null],
    [0, null],
    [1001, null],
    [2.5, null],
    ["30", null],
  ])("limits.turns_per_hour %j reads as %j", (v, want) => {
    const t = readThread(
      wireThread([wireTurn(0)], {
        limits: {
          follow_ups: 5,
          clarify_rounds: 2,
          open_hours: 12,
          max_question: 1000,
          turns_per_hour: v,
        },
      }),
    )!;
    expect(t.turnsPerHour).toBe(want);
  });

  it("reads a request for details in the catalogue's wording", () => {
    const t = readThread(
      wireThread([wireAsk(0, ["weight_kg", "danger_signs_child"])]),
    )!;
    const c = t.turns[0]!.clarification!;
    expect(c.items!.map((i) => [i.code, i.label, i.input.type])).toEqual([
      ["weight_kg", "Weight (kg)", "number"],
      ["danger_signs_child", "General danger signs", "checklist"],
    ]);
  });

  it("shows no form when any requested item can't be read", () => {
    const raw = wireAsk(0, ["weight_kg", "age"]);
    raw.clarification.codes[1].input.type = "slider";
    const c = readThread(wireThread([raw]))!.turns[0]!.clarification!;
    expect(c.items).toBeNull();
  });

  it("keeps a clarification turn's values, and no question text", () => {
    const t = readThread(
      wireThread([
        wireAsk(0, ["weight_kg", "pregnancy_status"], {
          clarification: {
            ...wireAsk(0, ["weight_kg", "pregnancy_status"]).clarification,
            answered: true,
          },
        }),
        wireTurn(1, {
          turn_kind: "clarification",
          question: "[details added]",
          added: [
            { code: "weight_kg", label: "Weight (kg)", text: "12 kg" },
            { code: "BAD", label: "x", text: "y" },
          ],
          unavailable: ["pregnancy_status", "Not A Code"],
        }),
      ]),
    )!;
    const c = t.turns[1]!;
    expect(c.question).toBe("");
    expect(c.added).toEqual([
      { code: "weight_kg", label: "Weight (kg)", text: "12 kg" },
    ]);
    expect(c.unavailable).toEqual(["pregnancy_status"]);
  });
});

describe("text deleted after 24 hours (core 1.55.0)", () => {
  it("reads a purged turn and a thread closed as text_deleted", () => {
    const t = readThread(
      wireThread(
        [wireTurn(0, { question: "", text_purged: true }), wireTurn(1)],
        { state: "closed", closed_reason: "text_deleted" },
      ),
    );
    expect(t).not.toBeNull();
    expect(t!.state).toBe("closed");
    expect(t!.closedReason).toBe("text_deleted");
    expect(t!.turns.map((x) => x.textPurged)).toEqual([true, false]);
    expect(turnWords(t!.turns, t!.turns[0]!)).toBe(TEXT_DELETED);
    expect(turnWords(t!.turns, t!.turns[1]!)).toBe("Synthetic follow-up 1");
    expect(closedText("text_deleted", 0)).toMatch(
      /deleted 24 hours after the answer\. Start a new consultation/,
    );
  });

  it("is not purged unless core says exactly true", () => {
    const t = readThread(wireThread([wireTurn(0, { text_purged: "yes" })]));
    expect(t!.turns[0]!.textPurged).toBe(false);
  });
});

describe("readInput", () => {
  it("reads every input type of the catalogue", () => {
    for (const item of Object.values(CATALOGUE_ITEMS))
      expect(readInput(structuredClone(item.input))).not.toBeNull();
  });

  it.each([
    ["an unknown type", { type: "slider", min: 0, max: 1 }],
    ["a number with min above max", { type: "number", min: 5, max: 1 }],
    ["a number without bounds", { type: "number", unit: "kg" }],
    [
      "an age in weeks",
      { type: "age", units: [{ unit: "weeks", min: 0, max: 4 }] },
    ],
    ["a choice with no choices", { type: "choice", choices: [] }],
    [
      "a choice whose extra names no choice",
      {
        type: "choice",
        choices: [{ value: "a", label: "A" }],
        extra: { when: "b", key: "k", label: "K", min: 1, max: 2 },
      },
    ],
    [
      "a checklist whose none is also a choice",
      {
        type: "checklist",
        choices: [{ value: "none", label: "None" }],
        none: { value: "none", label: "None" },
      },
    ],
    [
      "fields needing more than there are",
      {
        type: "fields",
        min_filled: 2,
        fields: [{ key: "a", label: "A", min: 1, max: 2 }],
      },
    ],
    [
      "a field with both bounds and choices",
      {
        type: "fields",
        min_filled: 1,
        fields: [
          {
            key: "a",
            label: "A",
            min: 1,
            max: 2,
            choices: [{ value: "x", label: "X" }],
          },
        ],
      },
    ],
  ])("is null for %s", (_n, raw) => {
    expect(readInput(raw)).toBeNull();
  });
});

describe("readOutcome", () => {
  it("is an answer from an older core, needs_info as sent, else unknown", () => {
    expect(readOutcome("completed", undefined)).toBe("answer");
    expect(readOutcome("completed", null)).toBe("answer");
    expect(readOutcome("completed", "answer")).toBe("answer");
    expect(readOutcome("completed", "needs_info")).toBe("needs_info");
    expect(readOutcome("completed", "advice")).toBe("unknown");
    expect(readOutcome("processing", "needs_info")).toBeNull();
  });
});

describe("readEarlierTurns", () => {
  it("keeps only well-formed turns before the corrected one, in order", () => {
    expect(
      readEarlierTurns(
        [
          {
            turn_no: 1,
            turn_kind: "follow_up",
            masked_question: "What if [PERSON] is pregnant?",
          },
          {
            turn_no: 0,
            turn_kind: "question",
            masked_question: "First, masked",
          },
          {
            turn_no: 2,
            turn_kind: "follow_up",
            masked_question: "the corrected one",
          },
          { turn_no: 1, turn_kind: "follow_up", masked_question: "repeat" },
          { turn_no: 0, turn_kind: "chat", masked_question: "x" },
          "junk",
        ],
        2,
      ),
    ).toEqual([
      { turnNo: 0, kind: "question", maskedQuestion: "First, masked" },
      {
        turnNo: 1,
        kind: "follow_up",
        maskedQuestion: "What if [PERSON] is pregnant?",
      },
    ]);
    expect(readEarlierTurns("nope", 3)).toEqual([]);
    expect(
      readEarlierTurns(
        [{ turn_no: 0, turn_kind: "question", masked_question: "x" }],
        0,
      ),
    ).toEqual([]);
  });
});
