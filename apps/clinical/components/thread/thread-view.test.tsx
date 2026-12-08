import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Providers } from "@/app/providers";
import { TEST_USER } from "@/tests/auth-wrapper";
import type { ClinicalResultOut, QueryCreateIn } from "@/lib/api/contract";
import { ApiError } from "@/lib/api/errors";
import { RateLimitedError } from "@mhai/api-client/errors";
import { clock } from "@/lib/thread/wording";
import { FIXTURES } from "@/lib/api/fixtures";
import { readThread, type Thread } from "@/lib/thread/read";
import { useSession, type SessionItem } from "@/lib/session-store";
import { wireAsk, wireThread, wireTurn } from "@/tests/thread";

const push = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push, replace: vi.fn() }),
  usePathname: () => "/c/root-1",
  useSearchParams: () => new URLSearchParams(),
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));
const createTurn = vi.fn();
const rateClarification = vi.fn(async () => {});
const sendFeedback = vi.fn(async () => ({ status: "recorded" }));
vi.mock("@/lib/api/client", () => ({
  getClient: () => ({ createTurn, rateClarification, sendFeedback }),
}));

type St = {
  status: "completed" | "processing";
  outcome: "answer" | "needs_info" | null;
};
const status = vi.fn(
  (id: string): St => (void id, { status: "completed", outcome: "answer" }),
);
const results = new Map<string, ClinicalResultOut>();
const threadState = { thread: null as Thread | null };
vi.mock("@/lib/queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/queries")>()),
  useQueryStatus: (id: string) => ({
    ...status(id),
    progress: 0.4,
    stage: null,
    activity: null,
    queueAhead: null,
    stalled: false,
    error: null,
    failed: false,
  }),
  useResult: (id: string, enabled: boolean) => ({
    data: enabled ? results.get(id) : undefined,
    isError: false,
  }),
  useThread: () => ({
    thread: threadState.thread,
    unavailable: false,
    failed: false,
    loading: false,
    refetch: async () => {},
  }),
}));

import { ConsultationView } from "../consultation/consultation-view";

const QUERY: QueryCreateIn = {
  clinical_question: "Synthetic: cough and fever in a 3-year-old, treatment?",
  urgency: "routine",
  patient_data: { age: 3, sex: "female", symptoms: ["Cough", "Fever"] },
};
const ITEM: SessionItem = {
  id: "root-1",
  title: "Cough, 3 F",
  urgency: "routine",
  createdAt: 1,
  query: QUERY,
};
function Seeded({ children }: { children: ReactNode }) {
  const s = useSession();
  const { add } = s;
  useEffect(() => add(ITEM), [add]);
  return s.get("root-1") ? children : null;
}
const mount = (raw: unknown) => {
  threadState.thread = readThread(raw);
  if (!threadState.thread) throw new Error("test thread didn't read");
  return render(
    <Providers auth={{ initialUser: TEST_USER }}>
      <Seeded>
        <ConsultationView id="root-1" />
      </Seeded>
    </Providers>,
  );
};

beforeEach(() => {
  push.mockClear();
  createTurn.mockReset();
  rateClarification.mockClear();
  sendFeedback.mockClear();
  status
    .mockReset()
    .mockReturnValue({ status: "completed", outcome: "answer" });
  results.clear();
  results.set("root-1", { ...FIXTURES.high, query_id: "root-1" });
});

describe("the result screen as a thread", () => {
  it("keeps turn 0 as today, shows each follow-up's words, its own card and Asked after", async () => {
    results.set("turn-1", { ...FIXTURES.caution, query_id: "turn-1" });
    mount(
      wireThread([
        wireTurn(0),
        wireTurn(1, { question: "What if she is pregnant?" }),
      ]),
    );
    expect(
      (await screen.findAllByText("Unstable angina")).length,
    ).toBeGreaterThan(0);
    const follow = screen.getByRole("region", { name: "Follow-up" });
    expect(
      within(follow).getByText("What if she is pregnant?"),
    ).toBeInTheDocument();
    expect(
      within(follow).getByText("Asked after: answer 1"),
    ).toBeInTheDocument();
    expect(
      within(follow).getByText(FIXTURES.caution.diagnosis!),
    ).toBeInTheDocument();
    // Feedback per turn.
    expect(
      within(follow).getByRole("button", { name: /I agree/ }),
    ).toBeInTheDocument();
  });

  it("feedback on a follow-up goes to that turn's own query id", async () => {
    results.set("turn-1", { ...FIXTURES.high, query_id: "turn-1" });
    mount(wireThread([wireTurn(0), wireTurn(1)]));
    const follow = await screen.findByRole("region", { name: "Follow-up" });
    await userEvent.click(
      within(follow).getByRole("button", { name: /I agree/ }),
    );
    await vi.waitFor(() =>
      expect(sendFeedback).toHaveBeenCalledWith(
        { query_id: "turn-1", action: "validate" },
        expect.anything(),
      ),
    );
  });

  it("T17: an escalated follow-up shows its draft under the review banner and the not-verified label, with no confidence level", async () => {
    results.set("turn-1", { ...FIXTURES.review, query_id: "turn-1" });
    mount(
      wireThread([
        wireTurn(0),
        wireTurn(1, { decision: "ESCALATE", trust_band: null }),
      ]),
    );
    const follow = await screen.findByRole("region", { name: "Follow-up" });
    expect(
      within(follow).getByText(
        "This result needs clinician review before any clinical action is taken",
      ),
    ).toBeInTheDocument();
    // Closed at first (owner's decision, 1 Dec): opened on request.
    await userEvent.click(
      within(follow).getByRole("button", { name: "Show the unverified draft" }),
    );
    expect(
      within(follow).getByText("Possible assessment · not verified"),
    ).toBeInTheDocument();
    expect(
      within(follow).getByText(FIXTURES.review.diagnosis!),
    ).toBeInTheDocument();
    expect(within(follow).queryByText(/confidence$/i)).not.toBeInTheDocument();
    expect(
      within(follow).queryByText(/High confidence|Use with caution/),
    ).toBeNull();
    // Mark as reviewed needs the button; never "I agree".
    expect(
      within(follow).getByRole("button", { name: /Mark as reviewed/ }),
    ).toBeInTheDocument();
  });

  it("an escalated turn with no draft says so, as a single answer does", async () => {
    results.set("turn-1", {
      ...FIXTURES.review,
      query_id: "turn-1",
      response_text: "",
      citations: [],
    });
    mount(wireThread([wireTurn(0), wireTurn(1, { decision: "ESCALATE" })]));
    const follow = await screen.findByRole("region", { name: "Follow-up" });
    await userEvent.click(
      within(follow).getByRole("button", { name: "Show the unverified draft" }),
    );
    expect(
      within(follow).getByText(/No written answer is shown/),
    ).toBeInTheDocument();
  });

  it("the composer says what is left, and sends a follow-up of at most 1,000 characters", async () => {
    createTurn.mockResolvedValue({
      query_id: "turn-1",
      thread_id: "root-1",
      turn_no: 1,
      status: "queued",
    });
    mount(wireThread([wireTurn(0)]));
    const box = await screen.findByLabelText("Ask a follow-up");
    expect(
      screen.getByText(/4 follow-ups left · open until/),
    ).toBeInTheDocument();
    const send = screen.getByRole("button", { name: /^Send$/ });
    await userEvent.type(box, "ok");
    expect(send).toBeDisabled();
    await userEvent.type(box, " and if she weighs 12 kg?");
    await userEvent.click(send);
    await vi.waitFor(() =>
      expect(createTurn).toHaveBeenCalledWith(
        "root-1",
        { kind: "follow_up", question: "ok and if she weighs 12 kg?" },
        { idempotencyKey: expect.any(String) },
      ),
    );
  });

  it("past the hourly limit: says the limit and when to try again, and keeps nothing on this device", async () => {
    const now = Date.parse("2026-12-08T14:00:00Z");
    createTurn.mockRejectedValue(new RateLimitedError(1200, now));
    mount(wireThread([wireTurn(0)]));
    const box = await screen.findByLabelText("Ask a follow-up");
    await userEvent.type(box, "And if she weighs 12 kg?");
    await userEvent.click(screen.getByRole("button", { name: /^Send$/ }));
    expect(
      await screen.findByText(
        `You've reached this hospital's limit of 30 questions per hour; try again after ${clock(now + 1_200_000)}.`,
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText("Saved on this device")).toBeNull();
    expect(screen.queryByText(/sent automatically/)).toBeNull();
    // What was typed stays, to send later.
    expect(box).toHaveValue("And if she weighs 12 kg?");
  });

  it("while a turn runs: the progress view, and the composer disabled with the reason", async () => {
    status.mockImplementation((id) =>
      id === "turn-1"
        ? { status: "processing", outcome: null }
        : { status: "completed", outcome: "answer" },
    );
    mount(
      wireThread(
        [
          wireTurn(0),
          wireTurn(1, { status: "processing", outcome: null, decision: null }),
        ],
        { state: "busy" },
      ),
    );
    expect(await screen.findByLabelText("Ask a follow-up")).toBeDisabled();
    expect(
      screen.getByText("MHAI is checking the previous answer"),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "Analysing your question" }),
    ).toBeInTheDocument();
  });

  it("after a red flag the composer is replaced by the red-flag message", async () => {
    results.set("turn-1", { ...FIXTURES.review, query_id: "turn-1" });
    mount(
      wireThread(
        [wireTurn(0), wireTurn(1, { decision: "ESCALATE", red_flag: true })],
        { state: "closed", closed_reason: "red_flag" },
      ),
    );
    expect(
      await screen.findByText(
        "This consultation has a red-flag finding. Further answers would also need review: follow your hospital's escalation process.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText("Ask a follow-up")).toBeNull();
  });

  it("a red-flag turn says red flag on the answer too, and shows no draft", async () => {
    results.set("turn-1", {
      ...FIXTURES.review,
      query_id: "turn-1",
      escalation_reasons: ["red_flag"],
    });
    mount(
      wireThread(
        [wireTurn(0), wireTurn(1, { decision: "ESCALATE", red_flag: true })],
        { state: "closed", closed_reason: "red_flag" },
      ),
    );
    const follow = await screen.findByRole("region", { name: "Follow-up" });
    expect(within(follow).getByRole("alert")).toHaveTextContent(
      /red-flag \(danger\) sign/,
    );
    expect(within(follow).getByRole("alert")).not.toHaveTextContent(
      /evidence didn't support/,
    );
    expect(within(follow).queryByText(FIXTURES.review.diagnosis!)).toBeNull();
  });

  it("an escalation for missing evidence never closes with the red-flag message", async () => {
    results.set("turn-1", { ...FIXTURES.review, query_id: "turn-1" });
    mount(wireThread([wireTurn(0), wireTurn(1, { decision: "ESCALATE" })]));
    const follow = await screen.findByRole("region", { name: "Follow-up" });
    expect(within(follow).getByRole("alert")).toHaveTextContent(
      "The evidence didn't support enough of this answer",
    );
    expect(screen.queryByText(/red-flag/)).toBeNull();
    expect(await screen.findByLabelText("Ask a follow-up")).toBeEnabled();
  });

  it("a later turn it can't read: says so, never shows the thread as whole", async () => {
    results.set("turn-1", { ...FIXTURES.caution, query_id: "turn-1" });
    mount(
      wireThread([
        wireTurn(0),
        wireTurn(1),
        wireTurn(2, { turn_kind: "chat" }),
      ]),
    );
    expect(
      await screen.findByText(
        "This consultation has later questions that couldn't be loaded.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Try again" })).toBeEnabled();
    // Nothing more is asked on top of a turn the clinician can't see.
    expect(screen.queryByLabelText("Ask a follow-up")).toBeNull();
  });

  it("while the latest request for details is open: no follow-up, and why", async () => {
    status.mockReturnValue({ status: "completed", outcome: "needs_info" });
    mount(wireThread([wireAsk(0, ["weight_kg"])]));
    expect(await screen.findByLabelText("Ask a follow-up")).toBeDisabled();
    expect(
      screen.getByText(
        "Answer the details MHAI asked for, or mark them Not available, before asking a follow-up.",
      ),
    ).toBeInTheDocument();
  });

  it.each([
    ["follow_up_limit", /used all its follow-up questions/],
    ["expired", /This consultation closed at/],
    ["turned_off", /switched follow-up questions off/],
    ["patient_unavailable", /patient is no longer available/],
    ["details_changed", /The details requested have changed/],
    ["mystery", /can't take more questions/],
  ])(
    "closed (%s): says why and offers a new consultation with the clinician's own case",
    async (reason, text) => {
      mount(
        wireThread([wireTurn(0)], { state: "closed", closed_reason: reason }),
      );
      expect(await screen.findByText(text)).toBeInTheDocument();
      await userEvent.click(
        screen.getByRole("button", { name: /Start a new consultation/ }),
      );
      // The pre-filled form from the first question's own typed case.
      expect(push).toHaveBeenCalledWith(
        expect.stringMatching(/^\/\?edit=root-1&n=\d+$/),
      );
    },
  );
});

describe("a request for details", () => {
  const ask = (codes: Parameters<typeof wireAsk>[1]) =>
    wireThread([wireAsk(0, codes)]);

  it("shows the catalogue's wording, no confidence and no evidence, and sends exactly the codes asked", async () => {
    status.mockReturnValue({ status: "completed", outcome: "needs_info" });
    createTurn.mockResolvedValue({
      query_id: "turn-1",
      thread_id: "root-1",
      turn_no: 1,
      status: "queued",
    });
    mount(ask(["weight_kg", "danger_signs_child", "pregnancy_status"]));
    expect(
      await screen.findByRole("heading", {
        name: "MHAI needs more details to answer safely",
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Children's doses are worked out from weight."),
    ).toBeInTheDocument();
    expect(screen.queryByText(/confidence/i)).toBeNull();
    expect(screen.queryByRole("button", { name: /Evidence panel/ })).toBeNull();

    const weight = screen.getByRole("group", { name: "Weight (kg)" });
    await userEvent.type(within(weight).getByRole("spinbutton"), "12");
    const signs = screen.getByRole("group", { name: "General danger signs" });
    await userEvent.click(within(signs).getByLabelText("Convulsions"));
    // "None of these" stands alone.
    await userEvent.click(within(signs).getByLabelText("None of these"));
    expect(within(signs).getByLabelText("Convulsions")).not.toBeChecked();
    const preg = screen.getByRole("group", { name: "Pregnancy status" });
    await userEvent.click(within(preg).getByLabelText("Not available"));
    await userEvent.click(
      screen.getByRole("button", { name: "Submit details" }),
    );
    await vi.waitFor(() =>
      expect(createTurn).toHaveBeenCalledWith(
        "root-1",
        {
          kind: "clarification",
          clarification_id: "0f0f0f0f-0f0f-4f0f-8f0f-000000000000",
          answers: { weight_kg: 12, danger_signs_child: ["none"] },
          unavailable: ["pregnancy_status"],
        },
        { idempotencyKey: expect.any(String) },
      ),
    );
  });

  it("checks the bounds before sending, and sends nothing until fixed", async () => {
    status.mockReturnValue({ status: "completed", outcome: "needs_info" });
    mount(ask(["weight_kg"]));
    const weight = await screen.findByRole("group", { name: "Weight (kg)" });
    await userEvent.type(within(weight).getByRole("spinbutton"), "450");
    await userEvent.click(
      screen.getByRole("button", { name: "Submit details" }),
    );
    expect(
      await screen.findByText(
        "Enter a number from 0.3 to 400 kg, or choose Not available.",
      ),
    ).toBeInTheDocument();
    expect(createTurn).not.toHaveBeenCalled();
  });

  it("422 clarification_mismatch: a clear message, never the code", async () => {
    status.mockReturnValue({ status: "completed", outcome: "needs_info" });
    createTurn.mockRejectedValue(new ApiError(422, "clarification_mismatch"));
    mount(ask(["weight_kg"]));
    const weight = await screen.findByRole("group", { name: "Weight (kg)" });
    await userEvent.type(within(weight).getByRole("spinbutton"), "12");
    await userEvent.click(
      screen.getByRole("button", { name: "Submit details" }),
    );
    expect(
      await screen.findByText(
        /The details requested have changed or were already sent/,
      ),
    ).toBeInTheDocument();
    expect(document.body.textContent).not.toContain("clarification_mismatch");
  });

  it("Was this needed? sends a rating, with no free text", async () => {
    status.mockReturnValue({ status: "completed", outcome: "needs_info" });
    mount(ask(["weight_kg"]));
    await userEvent.click(await screen.findByRole("button", { name: "No" }));
    await vi.waitFor(() =>
      expect(rateClarification).toHaveBeenCalledWith(
        "0f0f0f0f-0f0f-4f0f-8f0f-000000000000",
        "not_needed",
        { idempotencyKey: expect.any(String) },
      ),
    );
  });

  it("an item this app can't render: no form at all", async () => {
    status.mockReturnValue({ status: "completed", outcome: "needs_info" });
    const raw = ask(["weight_kg"]);
    raw.turns[0].clarification.codes[0].input.type = "slider";
    mount(raw);
    expect(
      await screen.findByText(/can't be shown in this version of the app/),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Submit details" })).toBeNull();
  });
});
