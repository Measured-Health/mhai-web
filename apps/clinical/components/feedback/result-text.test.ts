import { describe, expect, it } from "vitest";
import type { ClinicalResultOut } from "@/lib/api/contract";
import { FIXTURES } from "@/lib/api/fixtures";
import { FORBIDDEN_TERMS } from "@/lib/labels";
import { toResultView } from "@/lib/result-view";
import { parseBody } from "../result/parse-body";
import { resultAsText } from "./result-text";

const text = (r: ClinicalResultOut) =>
  resultAsText(toResultView(r), parseBody(r.response_text, r.citations));

describe("resultAsText", () => {
  it("includes diagnosis, confidence, steps with numbered sources and the disclaimer", () => {
    const t = text(FIXTURES.high);
    expect(t).toContain("Unstable angina (ICD-10 I20.0)");
    expect(t).toContain("High confidence");
    expect(t).toMatch(/1\. 12-lead ECG within 10 minutes of arrival \[1\]/);
    expect(t).toContain("[1] AHA 2021 Chest Pain Guideline");
    expect(t).toContain("Decision support only.");
  });
  it("carries the review banner on a needs-review result and no confidence", () => {
    const t = text(FIXTURES.review);
    expect(t).toMatch(/needs clinician review/i);
    expect(t).not.toContain("confidence");
    expect(t).toContain("[removed by safety checks]");
  });
  it("uses the screen's banner copy: neutral for degraded, evidence-failure for escalated", () => {
    const d = text({ ...FIXTURES.high, degraded: true });
    expect(d).toContain(
      "Checks ran in a reduced mode, so this answer needs clinician review before use.",
    );
    expect(d).not.toMatch(/evidence didn't support/);
    expect(text(FIXTURES.review)).toContain(
      "The evidence didn't support enough of this answer",
    );
  });
  it("keeps the review eyebrow and the reduced-accuracy notice", () => {
    const t = text(FIXTURES.review);
    expect(t).toContain("Possible assessment · not verified");
    expect(t).toContain(
      "Reduced-accuracy mode: Evidence checking is running in reduced-accuracy mode.",
    );
    const h = text(FIXTURES.high);
    expect(h).not.toContain("Possible assessment");
    expect(h).not.toContain("Reduced-accuracy mode");
  });
  it("prints 'Use with caution' once on a caution result", () => {
    const t = text(FIXTURES.caution);
    expect(t.match(/Use with caution/g)).toHaveLength(1);
  });
  it("keeps the caution banner when the score is null", () => {
    const t = text({ ...FIXTURES.caution, trust_score: null });
    expect(t).toContain("Use with caution");
  });
  it("shows no confidence line when the score is null, and no ICD line without a code", () => {
    const t = text({ ...FIXTURES.high, trust_score: null, icd10_code: null });
    expect(t).not.toContain("High confidence");
    expect(t).not.toContain("ICD-10");
  });
  it("mentions consistent reasoning only when stability exists", () => {
    expect(text(FIXTURES.high)).not.toContain("consistent reasoning");
    const withStability: ClinicalResultOut = {
      ...FIXTURES.high,
      guardrail_details: {
        ...FIXTURES.high.guardrail_details,
        l2_entropy: { stability: 0.9 },
      },
    };
    expect(text(withStability)).toContain("consistent reasoning");
  });
  it.each(Object.entries(FIXTURES))("uses no forbidden words (%s)", (_k, r) => {
    const t = text(r);
    for (const term of FORBIDDEN_TERMS)
      expect(t).not.toMatch(new RegExp(`\\b${term}\\b`, "i"));
  });
  it("a red-flag or outside-scope escalation copies only the banner and the reason, never the draft", () => {
    for (const reason of ["red_flag", "outside_scope"]) {
      const t = text({ ...FIXTURES.review, escalation_reasons: [reason] });
      expect(t).not.toContain(FIXTURES.review.diagnosis!);
      expect(t).not.toMatch(
        /IV potassium|Possible assessment|Recommended next steps/,
      );
      expect(t).toContain("Decision support only.");
    }
  });
  it("copies the step-by-step format as headed, numbered steps with source numbers, never raw tags", () => {
    const claim = "STEP 2 - MANAGE: Give oral fluids [KB#6500003].";
    const r: ClinicalResultOut = {
      ...FIXTURES.high,
      response_text: `ANSWER: STEP 1 - ASSESS: Check the temperature [KB#6500003]. ${claim}`,
      citations: [
        {
          ...FIXTURES.high.citations[0]!,
          chunk_id: "KB#6500003",
          source_title: "Synthetic fever guideline",
          claim_text: claim,
          action: "PASS",
        },
      ],
    };
    const t = text(r);
    expect(t).toContain(
      [
        "Recommended next steps:",
        "Assess:",
        "1. Check the temperature.",
        "Manage:",
        "2. Give oral fluids. [1]",
      ].join("\n"),
    );
    expect(t).toContain("[1] Synthetic fever guideline");
    expect(t).not.toMatch(/KB#|STEP \d|ANSWER:/);
  });
});

describe("Differs from the earlier answer in the copied text", () => {
  const marked: ClinicalResultOut = {
    ...FIXTURES.high,
    citations: FIXTURES.high.citations.map((c, i) =>
      i === 1 ? { ...c, changed_from_earlier: true } : c,
    ),
  };

  it("adds the notice to a follow-up's changed step only", () => {
    const t = resultAsText(
      toResultView(marked),
      parseBody(marked.response_text, marked.citations, true),
    );
    expect(t).toMatch(
      /2\. Serial high-sensitivity troponin at 0 and 3 hours \[\d\] \(Differs from the earlier answer\)/,
    );
    expect(t.match(/Differs from the earlier answer/g)).toHaveLength(1);
  });

  it("adds nothing to a first question", () => {
    expect(text(marked)).not.toContain("Differs from the earlier answer");
  });

  it("adds nothing to a step the safety checks removed", () => {
    const r: ClinicalResultOut = {
      ...FIXTURES.review,
      citations: FIXTURES.review.citations.map((c) => ({
        ...c,
        changed_from_earlier: true,
      })),
    };
    const t = resultAsText(
      toResultView(r),
      parseBody(r.response_text, r.citations, true),
    );
    // Step 1 (FLAG) keeps the notice; step 2 (REDACT) is removed.
    expect(t.match(/Differs from the earlier answer/g)).toHaveLength(1);
    expect(t).toMatch(/2\. \[removed by safety checks\]$/m);
  });
});

describe("Differs from the earlier answer with the step-by-step format and escalations", () => {
  const claim = "STEP 2 - MANAGE: Give oral fluids [KB#6500003].";
  const r: ClinicalResultOut = {
    ...FIXTURES.high,
    response_text: `ANSWER: STEP 1 - ASSESS: Check the temperature [KB#6500003]. ${claim}`,
    citations: [
      {
        ...FIXTURES.high.citations[0]!,
        chunk_id: "KB#6500003",
        source_title: "Synthetic fever guideline",
        claim_text: claim,
        action: "PASS",
        changed_from_earlier: true,
      },
    ],
  };
  const followUp = (x: ClinicalResultOut) =>
    resultAsText(
      toResultView(x),
      parseBody(x.response_text, x.citations, true),
    );

  it("adds the notice after the changed step's source number, under its heading", () => {
    expect(followUp(r)).toContain(
      [
        "Assess:",
        "1. Check the temperature.",
        "Manage:",
        "2. Give oral fluids. [1] (Differs from the earlier answer)",
      ].join("\n"),
    );
  });

  it("a red-flag or outside-scope escalation copies no notice", () => {
    for (const reason of ["red_flag", "outside_scope"]) {
      const t = followUp({
        ...FIXTURES.review,
        citations: FIXTURES.review.citations.map((c) => ({
          ...c,
          changed_from_earlier: true,
        })),
        escalation_reasons: [reason],
      });
      expect(t).not.toContain("Differs from the earlier answer");
    }
  });
});
