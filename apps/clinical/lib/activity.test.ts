import { describe, expect, it } from "vitest";
import {
  movementKey,
  readActivity,
  readQueueAhead,
  waitingAnnouncement,
  waitingLine,
} from "./activity";
import { FORBIDDEN_TERMS } from "./labels";

const DRAFT = "The synthetic dose is 5 mg twice daily.";

describe("readActivity (core 1.50.0, fail closed)", () => {
  it("reads the exact shapes", () => {
    expect(
      readActivity("processing", { step: "writing", done: null, total: null }),
    ).toEqual({ step: "writing", done: null, total: null });
    expect(
      readActivity("processing", {
        step: "checking_claims",
        done: 4,
        total: 9,
      }),
    ).toEqual({ step: "checking_claims", done: 4, total: 9 });
  });

  it.each([
    ["an older core", undefined],
    ["null", null],
    ["an array", []],
    ["free text as the step", { step: DRAFT, done: null, total: null }],
    ["an old stage name", { step: "generation", done: null, total: null }],
    ["an extra key", { step: "writing", done: null, total: null, text: DRAFT }],
    ["a missing key", { step: "writing" }],
    ["counts on another step", { step: "writing", done: 1, total: 2 }],
    ["done over total", { step: "checking_claims", done: 10, total: 9 }],
    ["a zero total", { step: "checking_claims", done: 0, total: 0 }],
    ["a total over 200", { step: "checking_claims", done: 1, total: 201 }],
    ["a fraction", { step: "checking_claims", done: 1.5, total: 9 }],
    ["a string count", { step: "checking_claims", done: "4", total: 9 }],
    ["one count only", { step: "checking_claims", done: 4, total: null }],
  ])("refuses %s", (_name, raw) => {
    expect(readActivity("processing", raw)).toBeNull();
  });

  it("is null unless the question is processing", () => {
    const a = { step: "writing", done: null, total: null };
    for (const s of ["queued", "completed", "failed", undefined])
      expect(readActivity(s, a)).toBeNull();
  });
});

describe("readQueueAhead", () => {
  it("reads 0 to 3 while queued only", () => {
    for (const n of [0, 1, 2, 3]) expect(readQueueAhead("queued", n)).toBe(n);
    for (const raw of [4, -1, 1.5, "1", null, undefined])
      expect(readQueueAhead("queued", raw)).toBeNull();
    expect(readQueueAhead("processing", 1)).toBeNull();
  });
});

describe("the waiting words", () => {
  it("says the queue place in plain words", () => {
    expect(waitingLine(null, 0)).toBe("Your question is next.");
    expect(waitingLine(null, 1)).toBe("1 question ahead of yours.");
    expect(waitingLine(null, 2)).toBe("2 questions ahead of yours.");
    expect(waitingLine(null, 3)).toBe("3 or more questions ahead of yours.");
  });

  it("says the step, with claim counts while checking", () => {
    const line = (step: string, done: number | null = null, total = done) =>
      waitingLine(readActivity("processing", { step, done, total }), null);
    expect(line("preparing")).toBe("Getting your question ready…");
    expect(line("finding_passages")).toBe("Finding guideline passages…");
    expect(line("writing")).toBe("Writing the answer…");
    expect(line("checking_claims")).toBe(
      "Checking the answer against the guidelines…",
    );
    expect(
      waitingLine({ step: "checking_claims", done: 4, total: 9 }, null),
    ).toBe("Checking 4 of 9 claims against the guidelines…");
    expect(line("rewriting_claim")).toBe(
      "Rewriting a claim that didn't check out…",
    );
    expect(line("finishing")).toBe("Finishing up…");
  });

  it("is nothing without activity or a queue place (today's screen)", () => {
    expect(waitingLine(null, null)).toBeNull();
    expect(waitingAnnouncement(null, null)).toBeNull();
  });

  it("announces the step, never the counts", () => {
    const a = waitingAnnouncement(
      { step: "checking_claims", done: 4, total: 9 },
      null,
    );
    expect(a).toBe("Checking the answer against the guidelines");
    expect(a).not.toMatch(/\d/);
    expect(
      waitingAnnouncement({ step: "checking_claims", done: 5, total: 9 }, null),
    ).toBe(a);
  });

  it("uses no backend terms", () => {
    const all = [
      ...[0, 1, 2, 3].map((n) => waitingLine(null, n)),
      ...(
        [
          "preparing",
          "finding_passages",
          "writing",
          "checking_claims",
          "rewriting_claim",
          "finishing",
        ] as const
      ).map((step) => waitingLine({ step, done: null, total: null }, null)),
    ].join(" ");
    for (const t of FORBIDDEN_TERMS) expect(all).not.toContain(t);
  });

  it("moves with any reported change", () => {
    const k = (done: number) =>
      movementKey({ step: "checking_claims", done, total: 9 }, null);
    expect(k(4)).not.toBe(k(5));
    expect(movementKey(null, 2)).not.toBe(movementKey(null, 1));
    expect(movementKey(null, null)).toBe("");
  });
});
