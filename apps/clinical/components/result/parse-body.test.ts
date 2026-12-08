import { describe, expect, it } from "vitest";
import { parseBody } from "./parse-body";

const cite = (t: string) => ({
  chunk_id: t,
  source_title: t,
  excerpt: "",
  claim_text: "",
  nli_label: "ENTAILMENT" as const,
  nli_confidence: 1,
  action: "PASS" as const,
  reason: "",
});

describe("parseBody", () => {
  it("splits summary and cited steps", () => {
    const r = parseBody("Summary line.\n- Step one [1]\n- Step two", [
      cite("A"),
    ]);
    expect(r.summary).toBe("Summary line.");
    expect(r.steps).toEqual([
      { text: "Step one", citations: [cite("A")], group: null },
      { text: "Step two", citations: [], group: null },
    ]);
  });
  it("ignores markers that point past the citation list", () => {
    expect(parseBody("- Step [7]", []).steps).toEqual([
      { text: "Step", citations: [], group: null },
    ]);
  });
  it("handles empty text", () => {
    expect(parseBody("", [])).toEqual({
      summary: "",
      summaryCitations: [],
      steps: [],
    });
  });
  it("treats whitespace-only text as empty", () => {
    expect(parseBody("  \n \r\n", [])).toEqual({
      summary: "",
      summaryCitations: [],
      steps: [],
    });
  });
  it("uses the whole text as the summary when there are no bullets", () => {
    expect(parseBody("First part.\r\nSecond part.", [])).toEqual({
      summary: "First part. Second part.",
      summaryCitations: [],
      steps: [],
    });
  });
  it("ignores a [0] marker instead of wrapping to the last citation", () => {
    expect(parseBody("- Step [0]", [cite("A")]).steps).toEqual([
      { text: "Step", citations: [], group: null },
    ]);
  });

  describe("the step-by-step format", () => {
    // As the pipeline stores the checks: claim text with the scaffold and
    // the tag, whitespace joined (synthetic sources and sentences).
    const check = (
      chunk: string,
      claim: string,
      action: "PASS" | "FLAG" | "REDACT" = "PASS",
    ) => ({
      ...cite(chunk),
      source_title: `Source ${chunk}`,
      claim_text: claim,
      action,
    });
    const ANSWER = [
      "ANSWER:",
      "STEP 1 - ASSESS: Check the temperature and look for danger signs [KB#6500003].",
      "STEP 2 - MANAGE: Give oral fluids and paracetamol for the fever [KB#6500003].",
      "STEP 3 - MANAGE: Refer at once if the child cannot drink [KB#6500007].",
      "STEP 4 - ADVISE: Tell the carer to come back if the fever lasts two days [KB#1234].",
    ].join("\n");
    const checks = [
      check(
        "KB#6500003",
        "ANSWER: STEP 1 - ASSESS: Check the temperature and look for danger signs [KB#6500003].",
      ),
      check(
        "KB#6500003",
        "STEP 2 - MANAGE: Give oral fluids and paracetamol for the fever [KB#6500003].",
        "FLAG",
      ),
      check(
        "KB#6500007",
        "STEP 3 - MANAGE: Refer at once if the child cannot drink [KB#6500007].",
        "REDACT",
      ),
    ];

    it("reads each step under its heading, with no raw tag left", () => {
      const r = parseBody(ANSWER, checks);
      expect(r.summary).toBe("");
      expect(r.steps.map((s) => [s.group, s.text])).toEqual([
        ["Assess", "Check the temperature and look for danger signs."],
        ["Manage", "Give oral fluids and paracetamol for the fever."],
        ["Manage", "Refer at once if the child cannot drink."],
        ["Advise", "Tell the carer to come back if the fever lasts two days."],
      ]);
      expect(JSON.stringify(r.steps.map((s) => s.text))).not.toMatch(
        /KB#|STEP|ANSWER/,
      );
    });

    it("keeps each claim's own check: by source and sentence, never guessed", () => {
      const r = parseBody(ANSWER, checks);
      expect(r.steps[0]!.citations).toEqual([checks[0]]);
      // Same source as step 1, but its own claim's check.
      expect(r.steps[1]!.citations).toEqual([checks[1]]);
      expect(r.steps[2]!.citations).toEqual([checks[2]]);
      // A tag with no check of its claim shows none.
      expect(r.steps[3]!.citations).toEqual([]);
    });

    it("reads the steps run together on one line, as the doctors saw them", () => {
      const one = ANSWER.replace(/\n/g, " ");
      const r = parseBody(one, checks);
      expect(r.steps).toHaveLength(4);
      expect(r.steps[1]).toEqual({
        text: "Give oral fluids and paracetamol for the fever.",
        citations: [checks[1]],
        group: "Manage",
      });
    });

    it("reads several tags in one bracket, and text before the first step as the summary", () => {
      const r = parseBody(
        "Likely uncomplicated malaria. STEP 1 – DOSE: Give the first dose now [KB#1111, KB#2222].",
        [
          check(
            "KB#2222",
            "STEP 1 – DOSE: Give the first dose now [KB#1111, KB#2222].",
          ),
          check("KB#9999", "Give the first dose now."),
        ],
      );
      expect(r.summary).toBe("Likely uncomplicated malaria.");
      expect(r.steps).toHaveLength(1);
      expect(r.steps[0]!.text).toBe("Give the first dose now.");
      expect(r.steps[0]!.group).toBe("Dose");
      // Only the cited source's check: KB#9999 isn't cited by this step.
      expect(r.steps[0]!.citations.map((c) => c.chunk_id)).toEqual(["KB#2222"]);
    });

    it("drops a step label with nothing after it", () => {
      expect(parseBody("ANSWER: STEP 1 - ASSESS:", []).steps).toEqual([]);
    });
  });

  it("never shows a knowledge-base tag in the other format either", () => {
    const c = {
      ...cite("KB#1234"),
      claim_text: "Fever needs a test [KB#1234].",
    };
    const r = parseBody(
      "Fever needs a test [KB#1234].\n- Treat the cause [KB#5678]",
      [c],
    );
    expect(r.summary).toBe("Fever needs a test.");
    expect(r.summaryCitations).toEqual([c]);
    expect(r.steps).toEqual([
      { text: "Treat the cause", citations: [], group: null },
    ]);
  });
});

describe("Differs from the earlier answer (core 1.52.0)", () => {
  const changed = (t: string, v: unknown) =>
    ({ ...cite(t), changed_from_earlier: v }) as ReturnType<typeof cite>;

  it("marks a follow-up's changed claim", () => {
    const r = parseBody(
      "- Step one [1]\n- Step two [2]",
      [changed("A", true), cite("B")],
      true,
    );
    expect(r.steps[0]).toMatchObject({ text: "Step one", differs: true });
    expect(r.steps[1]).not.toHaveProperty("differs");
  });

  it("never marks a first question's claims", () => {
    const r = parseBody("- Step one [1]", [changed("A", true)]);
    expect(r.steps[0]).not.toHaveProperty("differs");
  });

  it("reads anything but true as unchanged", () => {
    for (const v of ["true", 1, null, undefined, false]) {
      const r = parseBody("- Step one [1]", [changed("A", v)], true);
      expect(r.steps[0]).not.toHaveProperty("differs");
    }
  });
});

describe("Differs from the earlier answer in the step-by-step format", () => {
  const claim = "STEP 2 - MANAGE: Give oral fluids [KB#6500003].";
  const text = `ANSWER: STEP 1 - ASSESS: Check the temperature [KB#6500003]. ${claim}`;
  const check = (v: unknown) =>
    ({
      ...cite("Synthetic fever guideline"),
      chunk_id: "KB#6500003",
      claim_text: claim,
      changed_from_earlier: v,
    }) as ReturnType<typeof cite>;

  it("marks only the step whose own check changed, on a follow-up", () => {
    const r = parseBody(text, [check(true)], true);
    expect(r.steps.map((s) => [s.group, s.differs ?? false])).toEqual([
      ["Assess", false],
      ["Manage", true],
    ]);
  });

  it("marks nothing on a first question, or when the check isn't exactly true", () => {
    expect(parseBody(text, [check(true)]).steps.some((s) => s.differs)).toBe(
      false,
    );
    expect(
      parseBody(text, [check("true")], true).steps.some((s) => s.differs),
    ).toBe(false);
  });
});
