import { describe, expect, it } from "vitest";
import { wireThread, wireTurn } from "@/tests/thread";
import { completeness, knownLastTurn } from "./complete";
import { readThread } from "./read";
import { closedText, LATER_MISSING } from "./wording";

const two = () => readThread(wireThread([wireTurn(0), wireTurn(1)]))!;
const off = { thread: null, unavailable: true, failed: false };
const broken = { thread: null, unavailable: false, failed: true };

describe("knownLastTurn", () => {
  it("takes the highest of the session, the id's turn_no and its thread_id", () => {
    expect(knownLastTurn("root-1", undefined, {})).toBe(0);
    expect(knownLastTurn("root-1", 2, { threadId: "root-1", turnNo: 0 })).toBe(
      2,
    );
    expect(
      knownLastTurn("turn-3", undefined, { threadId: "root-1", turnNo: 3 }),
    ).toBe(3);
    // A thread_id that isn't the id: the id is itself a later turn.
    expect(
      knownLastTurn("turn-x", undefined, { threadId: "root-1", turnNo: null }),
    ).toBe(1);
  });
});

describe("completeness: later turns never go missing silently", () => {
  it("is whole when every known turn is in a readable thread", () => {
    expect(completeness({ ...broken, thread: two() }, 1)).toBe("whole");
  });

  it("is missing when the session knows of a turn the thread doesn't have", () => {
    expect(
      completeness({ thread: two(), unavailable: false, failed: false }, 2),
    ).toBe("missing");
  });

  it("waits while a read is under way rather than flashing missing", () => {
    expect(
      completeness(
        { thread: two(), unavailable: false, failed: false, fetching: true },
        2,
      ),
    ).toBe("pending");
  });

  it("is missing when a turn couldn't be read", () => {
    const t = readThread(
      wireThread([wireTurn(0), wireTurn(1, { turn_kind: "chat" })]),
    )!;
    expect(completeness({ ...off, unavailable: false, thread: t }, 0)).toBe(
      "missing",
    );
  });

  it("is today's single answer when off and no later turn is known, else missing", () => {
    expect(completeness(off, 0)).toBe("whole");
    expect(completeness(off, 1)).toBe("missing");
  });

  it("can't tell when the thread can't be read at all, unless turns are known", () => {
    expect(completeness(broken, 0)).toBe("unknown");
    expect(completeness(broken, 2)).toBe("missing");
  });

  it("says so in the agreed words", () => {
    expect(LATER_MISSING).toBe(
      "This consultation has later questions that couldn't be loaded",
    );
  });
});

describe("closedText (core 1.51.0 after review)", () => {
  it("names the new reasons, and an unknown one stays a plain closed line", () => {
    expect(closedText("patient_unavailable", 0)).toBe(
      "This consultation's patient is no longer available. Start a new consultation.",
    );
    expect(closedText("details_changed", 0)).toBe(
      "The details requested have changed. Start a new consultation.",
    );
    expect(closedText("unknown", 0)).toBe(
      "This consultation can't take more questions.",
    );
  });
});
