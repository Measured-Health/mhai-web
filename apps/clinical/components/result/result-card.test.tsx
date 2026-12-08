import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ClinicalResultOut } from "@/lib/api/contract";
import { FIXTURES } from "@/lib/api/fixtures";
import { toResultView } from "@/lib/result-view";
import { HighlightProvider } from "@/lib/highlight";
import { ToastProvider } from "@mhai/ui/toast";
import { parseBody } from "./parse-body";
import { ResultCard } from "./result-card";

const renderFor = (r: ClinicalResultOut) =>
  render(
    <HighlightProvider>
      <ResultCard
        view={toResultView(r)}
        parsed={parseBody(r.response_text, r.citations)}
      />
    </HighlightProvider>,
  );

const realClipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
afterEach(() => {
  if (realClipboard)
    Object.defineProperty(navigator, "clipboard", realClipboard);
  else delete (navigator as { clipboard?: unknown }).clipboard;
});

describe("ResultCard", () => {
  it("high: pill, diagnosis, ICD chip, cited steps, time and disclaimer", () => {
    renderFor(FIXTURES.high);
    expect(
      screen.getByRole("status", { name: /High confidence/ }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "Unstable angina" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /ICD-10 I20.0/ }),
    ).toHaveAttribute(
      "title",
      "ICD-10 diagnosis code: Unstable angina. Click to copy.",
    );
    expect(screen.getAllByText(/Verified/).length).toBeGreaterThan(0);
    expect(screen.getByText(/Completed in 11.8 s/)).toBeInTheDocument();
    expect(screen.getByText("3 sources")).toBeInTheDocument();
    expect(
      screen.getByText(
        /Final clinical judgement rests with the treating clinician/,
      ),
    ).toBeInTheDocument();
  });
  it("review: red banner, no confidence pill, 'possible assessment', removed claim struck through", async () => {
    renderFor(FIXTURES.review);
    await userEvent.click(
      screen.getByRole("button", { name: "Show the unverified draft" }),
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      "This result needs clinician review before any clinical action is taken",
    );
    expect(screen.queryByRole("status", { name: /confidence/i })).toBeNull();
    expect(
      screen.getByText(/Possible assessment · not verified/),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/IV potassium 40 mmol/).closest("s"),
    ).not.toBeNull();
    expect(screen.getByText(/reduced-accuracy mode/)).toBeInTheDocument();
  });
  it("review: never shows a confidence pill, even with a high score", () => {
    renderFor({ ...FIXTURES.high, degraded: true, trust_score: 0.99 });
    expect(screen.queryByRole("status", { name: /confidence/i })).toBeNull();
    expect(screen.queryByText(/High/)).toBeNull();
  });
  it("degraded with all claims verified: the banner doesn't say the evidence failed", () => {
    renderFor({ ...FIXTURES.high, degraded: true });
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent(
      "Checks ran in a reduced mode, so this answer needs clinician review before use.",
    );
    expect(alert).not.toHaveTextContent(/evidence didn't support/);
  });
  it("escalated: keeps the evidence-failure copy", () => {
    renderFor(FIXTURES.review);
    expect(screen.getByRole("alert")).toHaveTextContent(
      "The evidence didn't support enough of this answer",
    );
  });
  it("caution: shows the caution pill and banner", () => {
    renderFor(FIXTURES.caution);
    expect(
      screen.getByRole("status", { name: /Use with caution/ }),
    ).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "1 recommendation couldn't be matched to a guideline",
    );
  });
  it.each(["high", "caution"] as const)(
    "%s with a null score shows no confidence pill",
    (k) => {
      renderFor({ ...FIXTURES[k], trust_score: null });
      expect(
        screen.queryByRole("status", { name: /confidence|caution/i }),
      ).toBeNull();
      expect(screen.queryByText(/of 5 bars/)).toBeNull();
    },
  );
  it("copies the ICD-10 code and confirms only after the copy succeeds", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    const r = FIXTURES.high;
    render(
      <ToastProvider>
        <ResultCard
          view={toResultView(r)}
          parsed={parseBody(r.response_text, r.citations)}
        />
      </ToastProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: /ICD-10 I20.0/ }));
    expect(writeText).toHaveBeenCalledWith("I20.0");
    expect(await screen.findByText("ICD-10 code copied")).toBeInTheDocument();
  });
  it("says so when the code can't be copied", async () => {
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: vi.fn().mockRejectedValue(new Error("denied")) },
      configurable: true,
    });
    const r = FIXTURES.high;
    render(
      <ToastProvider>
        <ResultCard
          view={toResultView(r)}
          parsed={parseBody(r.response_text, r.citations)}
        />
      </ToastProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: /ICD-10 I20.0/ }));
    expect(
      await screen.findByText("Couldn't copy the code"),
    ).toBeInTheDocument();
    expect(screen.queryByText("ICD-10 code copied")).toBeNull();
  });
  it("hides the ICD chip when the code is null", () => {
    renderFor({ ...FIXTURES.high, icd10_code: null });
    expect(screen.queryByRole("button", { name: /ICD-10/ })).toBeNull();
    expect(screen.queryByText(/ICD-10/)).toBeNull();
  });
  it("renders without citations: no source count, no tags, steps kept", () => {
    renderFor({ ...FIXTURES.high, citations: [] });
    expect(
      screen.getByRole("heading", { name: "Unstable angina" }),
    ).toBeInTheDocument();
    expect(screen.queryByText(/\bsources?\b/)).toBeNull();
    expect(screen.queryByText(/Verified/)).toBeNull();
    expect(screen.getByText(/12-lead ECG/)).toBeInTheDocument();
  });
  it("renders with an empty answer: plain message, no empty body chrome", async () => {
    renderFor({
      ...FIXTURES.review,
      response_text: "",
      response_available: false,
      citations: [],
    });
    await userEvent.click(
      screen.getByRole("button", { name: "Show the unverified draft" }),
    );
    expect(screen.getByText(/No written answer is shown/)).toBeInTheDocument();
    expect(
      screen.queryByText(
        "The written assessment isn't available for this result.",
      ),
    ).toBeNull();
    expect(screen.queryByText("Recommended next steps")).toBeNull();
    expect(screen.queryByRole("list")).toBeNull();
  });
  it("renders with every optional field empty at once", () => {
    renderFor({
      ...FIXTURES.high,
      diagnosis: null,
      trust_score: null,
      icd10_code: null,
      citations: [],
      response_text: "",
      response_available: false,
    });
    expect(
      screen.getByRole("heading", { name: "Clinical assessment" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("status", { name: /confidence/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /ICD-10/ })).toBeNull();
  });
  it("never shows backend terms", () => {
    const { container } = renderFor(FIXTURES.caution);
    expect(container.textContent).not.toMatch(
      /trust score|NLI|entropy|REGENERATE|ESCALATE|\bPASS\b/,
    );
  });
});

describe("ResultCard, contract v1.2.0", () => {
  it("cited, details not stored: no '0 sources' chip and no tags on the steps", async () => {
    const { CITED_NOT_STORED } = await import("@/lib/api/fixtures");
    renderFor(CITED_NOT_STORED);
    expect(screen.queryByText(/\b0 sources\b/)).toBeNull();
    expect(screen.queryByText(/\[\d\]/)).toBeNull();
    expect(document.body.textContent).not.toMatch(/cited_chunk_ids|c1|c2/);
  });

  it("says who drafted it: a cloud draft names the provider and that details were masked", () => {
    renderFor(FIXTURES.high);
    expect(screen.getByText("Drafted by Anthropic (cloud AI)")).toBeVisible();
    expect(
      screen.getByText(
        "Identifying patient details were masked where detected before the question was sent.",
      ),
    ).toBeVisible();
  });

  it("a Gemini draft names Google Gemini from provider_code, with the masking notice", () => {
    renderFor({
      ...FIXTURES.high,
      generated_by: { route: "cloud", provider: null, provider_code: "gemini" },
    });
    expect(
      screen.getByText("Drafted by Google Gemini (cloud AI)"),
    ).toBeVisible();
    expect(screen.getByText(/were masked/)).toBeVisible();
  });

  it("a local draft says so, with no masking notice", () => {
    renderFor(FIXTURES.caution);
    expect(screen.getByText("Drafted by MHAI's own model")).toBeVisible();
    expect(screen.queryByText(/were masked/)).toBeNull();
  });

  it("without generated_by, nothing is said about who drafted it", () => {
    renderFor(FIXTURES.review);
    expect(screen.queryByText(/^Drafted by/)).toBeNull();
    expect(screen.queryByText(/were masked/)).toBeNull();
  });
  it("shows the step-by-step format as headed, numbered steps with citation chips", () => {
    const claim = "STEP 2 - MANAGE: Give oral fluids [KB#6500003].";
    renderFor({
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
    });
    expect(screen.getByRole("heading", { name: "Assess" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Manage" })).toBeInTheDocument();
    const lists = screen.getAllByRole("list");
    expect(lists[1]).toHaveAttribute("start", "2");
    expect(screen.getByText("Check the temperature.")).toBeInTheDocument();
    expect(
      screen.getByRole("button", {
        name: "Verified: Synthetic fever guideline",
      }),
    ).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/KB#|STEP \d|ANSWER:/);
  });
});

describe("ResultCard, escalations (core 1.53.0 escalation_reasons)", () => {
  const draftWords = /IV potassium 40 mmol/;
  it("every escalation starts with the draft closed, and opens it on request", async () => {
    renderFor({
      ...FIXTURES.review,
      escalation_reasons: ["missing_information"],
    });
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Details MHAI needs to answer this safely were missing from the question.",
    );
    expect(screen.queryByText(draftWords)).toBeNull();
    expect(
      screen.queryByRole("heading", { name: FIXTURES.review.diagnosis! }),
    ).toBeNull();
    const show = screen.getByRole("button", {
      name: "Show the unverified draft",
    });
    expect(show).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(show);
    expect(show).toHaveAttribute("aria-expanded", "true");
    expect(
      screen.getByText("Possible assessment · not verified"),
    ).toBeInTheDocument();
    expect(screen.getByText(draftWords)).toBeInTheDocument();
    await userEvent.click(
      screen.getByRole("button", { name: "Hide the unverified draft" }),
    );
    expect(screen.queryByText(draftWords)).toBeNull();
  });

  it.each([
    [["red_flag"], "Red-flag sign: escalate", /red-flag \(danger\) sign/],
    [
      ["outside_scope"],
      "Not a question MHAI answers",
      /doesn't look up other patients' records/,
    ],
    // A red flag wins over every other reason.
    [["outside_scope", "red_flag"], "Red-flag sign: escalate", /red-flag/],
  ])(
    "%j: only the banner and the reason, never the draft",
    (reasons, heading, why) => {
      const { container } = renderFor({
        ...FIXTURES.review,
        escalation_reasons: reasons,
      });
      expect(screen.getByRole("alert")).toHaveTextContent(why);
      expect(
        screen.getByRole("heading", { name: heading }),
      ).toBeInTheDocument();
      expect(
        screen.queryByRole("button", { name: /unverified draft/ }),
      ).toBeNull();
      expect(container.textContent).not.toMatch(draftWords);
      expect(container.textContent).not.toContain(FIXTURES.review.diagnosis!);
      expect(container.textContent).not.toMatch(/Possible assessment|ICD-10/);
    },
  );

  it("outside scope: says what MHAI answers, in plain words", () => {
    renderFor({ ...FIXTURES.review, escalation_reasons: ["outside_scope"] });
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent(
      "MHAI doesn't answer this kind of question",
    );
    expect(alert).toHaveTextContent(
      "MHAI answers clinical questions about the patient in front of you. It doesn't look up other patients' records or answer non-clinical requests.",
    );
    expect(alert).not.toHaveTextContent(/evidence|outside_scope/);
  });

  it("a degraded answer that didn't escalate keeps its draft open", () => {
    renderFor({ ...FIXTURES.high, degraded: true });
    expect(
      screen.queryByRole("button", { name: /unverified draft/ }),
    ).toBeNull();
    expect(
      screen.getByRole("heading", { name: "Unstable angina" }),
    ).toBeInTheDocument();
  });
});

describe("ResultCard: Differs from the earlier answer (core 1.52.0)", () => {
  const marked: ClinicalResultOut = {
    ...FIXTURES.high,
    citations: FIXTURES.high.citations.map((c, i) =>
      i === 0 ? { ...c, changed_from_earlier: true } : c,
    ),
  };
  const show = (followUp: boolean) =>
    render(
      <HighlightProvider>
        <ResultCard
          view={toResultView(marked)}
          parsed={parseBody(marked.response_text, marked.citations, followUp)}
        />
      </HighlightProvider>,
    );

  it("marks the changed claim of a follow-up, as a notice, not a warning", () => {
    show(true);
    const notes = screen.getAllByText("Differs from the earlier answer");
    expect(notes).toHaveLength(1);
    expect(notes[0]!.closest("li")).toHaveTextContent(
      /12-lead ECG within 10 minutes of arrival/,
    );
    expect(notes[0]!.closest("[role=alert]")).toBeNull();
    // The answer is shown as it would be without the marker.
    expect(
      screen.getByRole("status", { name: /High confidence/ }),
    ).toBeInTheDocument();
  });

  it("shows nothing on a first question", () => {
    show(false);
    expect(screen.queryByText("Differs from the earlier answer")).toBeNull();
  });
});

describe("ResultCard: Differs from the earlier answer with steps, a closed draft and Edit and resend", () => {
  const claim = "STEP 2 - MANAGE: Give oral fluids [KB#6500003].";
  const stepsAnswer: ClinicalResultOut = {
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
  const markAll = (r: ClinicalResultOut): ClinicalResultOut => ({
    ...r,
    citations: r.citations.map((c) => ({ ...c, changed_from_earlier: true })),
  });
  const show = (r: ClinicalResultOut, onEdit?: () => void) =>
    render(
      <HighlightProvider>
        <ResultCard
          view={toResultView(r)}
          parsed={parseBody(r.response_text, r.citations, true)}
          onEdit={onEdit}
        />
      </HighlightProvider>,
    );

  it("marks the changed numbered step under its heading, beside its citation chip", () => {
    show(stepsAnswer);
    const notes = screen.getAllByText("Differs from the earlier answer");
    expect(notes).toHaveLength(1);
    const li = notes[0]!.closest("li")!;
    expect(li).toHaveTextContent("Give oral fluids.");
    expect(li.closest("ol")).toHaveAttribute("start", "2");
    expect(screen.getByRole("heading", { name: "Manage" })).toBeInTheDocument();
    expect(
      screen.getByRole("button", {
        name: "Verified: Synthetic fever guideline",
      }),
    ).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/KB#|STEP \d|ANSWER:/);
  });

  it("stays inside a closed draft until it is opened, and never on a removed step", async () => {
    show(markAll(FIXTURES.review));
    expect(screen.queryByText("Differs from the earlier answer")).toBeNull();
    await userEvent.click(
      screen.getByRole("button", { name: "Show the unverified draft" }),
    );
    // Step 1 (needs review) keeps the notice; step 2 (removed) has none.
    expect(screen.getAllByText("Differs from the earlier answer")).toHaveLength(
      1,
    );
    for (const s of document.querySelectorAll("li s"))
      expect(s.closest("li")).not.toHaveTextContent("Differs");
  });

  it.each([["red_flag"], ["outside_scope"]])(
    "%s: no draft, so no notice",
    (reason) => {
      show({ ...markAll(FIXTURES.review), escalation_reasons: [reason] });
      expect(screen.queryByText("Differs from the earlier answer")).toBeNull();
      expect(
        screen.queryByRole("button", { name: /unverified draft/ }),
      ).toBeNull();
    },
  );

  it("keeps Edit and resend beside a marked follow-up", async () => {
    const onEdit = vi.fn();
    show(stepsAnswer, onEdit);
    expect(screen.getByText("Differs from the earlier answer")).toBeVisible();
    await userEvent.click(
      screen.getByRole("button", { name: "Edit and resend" }),
    );
    expect(onEdit).toHaveBeenCalledOnce();
  });
});
