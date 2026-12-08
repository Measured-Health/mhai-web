import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentProps } from "react";
import { describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api/errors";
import { turnErrorText } from "@/lib/queries";
import { RateLimitedError } from "@mhai/api-client/errors";
import { clock } from "@/lib/thread/wording";
import { readThread } from "@/lib/thread/read";
import { wireAsk, wireThread } from "@/tests/thread";
import { ClarifyCard, SENT_TEXT, WAITING_HERE_TEXT } from "./clarify-card";

type Codes = Parameters<typeof wireAsk>[1];
const clar = (codes: Codes) =>
  readThread(wireThread([wireAsk(0, codes)]))!.turns[0]!.clarification!;

const card = (
  codes: Codes,
  over: Partial<ComponentProps<typeof ClarifyCard>> = {},
) => {
  const props: ComponentProps<typeof ClarifyCard> = {
    clarification: clar(codes),
    canAnswer: true,
    sending: false,
    sendError: null,
    onSubmit: vi.fn(),
    onRate: vi.fn(),
    rating: { pending: false, failed: false },
    ...over,
  };
  const r = render(<ClarifyCard {...props} />);
  return { ...r, props };
};

const submit = () =>
  userEvent.click(screen.getByRole("button", { name: "Submit details" }));

describe("ClarifyCard: accessible problems and focus", () => {
  it("lists every problem in one summary alert, and focuses the first field to fix", async () => {
    const { props } = card([
      "weight_kg",
      "pregnancy_status",
      "danger_signs_child",
    ]);
    await submit();
    const alerts = screen.getAllByRole("alert");
    expect(alerts).toHaveLength(1);
    const summary = alerts[0]!;
    expect(summary).toHaveTextContent("Check 3 items:");
    expect(within(summary).getAllByRole("listitem")).toHaveLength(3);
    const weight = screen.getByRole("group", { name: "Weight (kg)" });
    expect(within(weight).getByRole("spinbutton")).toHaveFocus();
    expect(props.onSubmit).not.toHaveBeenCalled();
  });

  it("marks radios, checkboxes, selects and number boxes invalid, pointing at their message", async () => {
    const first = card(["pregnancy_status", "danger_signs_child", "age"]);
    await submit();
    const check = (name: string) => {
      const g = screen.getByRole("group", { name });
      const controls = [
        ...within(g).queryAllByRole("radio"),
        ...within(g).queryAllByRole("checkbox"),
        ...within(g).queryAllByRole("combobox"),
        ...within(g).queryAllByRole("spinbutton"),
      ];
      expect(controls.length).toBeGreaterThan(0);
      for (const c of controls) {
        expect(c).toHaveAttribute("aria-invalid", "true");
        const ids = c.getAttribute("aria-describedby")!.split(" ");
        const msg = ids
          .map((i) => document.getElementById(i))
          .find((el) => el?.id.endsWith("-err"));
        expect(msg?.textContent).toBeTruthy();
      }
    };
    check("Pregnancy status");
    check("General danger signs");
    check("Age");
    first.unmount();
    // A fields item: number boxes and a select (at most 3 items a request).
    card(["key_findings"]);
    await submit();
    check("Key findings");
  });

  it("clears an item's invalid state once it is changed", async () => {
    card(["weight_kg"]);
    await submit();
    const box = screen.getByRole("spinbutton");
    expect(box).toHaveAttribute("aria-invalid", "true");
    await userEvent.type(box, "12");
    expect(box).not.toHaveAttribute("aria-invalid");
    expect(screen.getByRole("alert")).toBeEmptyDOMElement();
  });

  it("a refusal from the server (or after a reload) focuses the summary", () => {
    card(["weight_kg"], {
      sendError: turnErrorText(new ApiError(422, "clarification_mismatch")),
    });
    const summary = screen.getByRole("alert");
    expect(summary).toHaveTextContent(/The details requested have changed/);
    expect(summary).toHaveFocus();
  });

  it("after a send the status line takes the focus", () => {
    const { rerender, props } = card(["weight_kg"]);
    rerender(<ClarifyCard {...props} sent="sent" />);
    expect(screen.getByRole("status")).toHaveTextContent(SENT_TEXT);
    expect(screen.getByText(SENT_TEXT)).toHaveFocus();
  });
});

describe("ClarifyCard: a turn waiting on this device", () => {
  it("locks the form and says the details are saved here", async () => {
    const { props } = card(["weight_kg"], { waitingHere: true });
    expect(screen.getByRole("spinbutton")).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Submit details" })).toBeNull();
    expect(screen.getByText(WAITING_HERE_TEXT)).toBeInTheDocument();
    expect(props.onSubmit).not.toHaveBeenCalled();
  });

  it("saved on this device after Submit details: locked, status focused", () => {
    const { rerender, props } = card(["weight_kg"]);
    rerender(<ClarifyCard {...props} sent="queued_here" waitingHere />);
    expect(screen.getByText(WAITING_HERE_TEXT)).toHaveFocus();
    expect(screen.getByRole("spinbutton")).toBeDisabled();
  });
});

describe("turnErrorText", () => {
  it("409 conflict reads as busy; 409 clarification_pending says what to do", () => {
    expect(turnErrorText(new ApiError(409, "conflict"))).toMatch(
      /checking the previous answer/,
    );
    expect(turnErrorText(new ApiError(409, "clarification_pending"))).toBe(
      "Answer the details MHAI asked for, or mark them Not available, before asking a follow-up.",
    );
  });
  it("429: the hospital's limit and when to try again, or plain words when core didn't say", () => {
    const now = Date.parse("2026-12-08T14:00:00Z");
    expect(turnErrorText(new RateLimitedError(600, now), 30)).toBe(
      `You've reached this hospital's limit of 30 questions per hour; try again after ${clock(now + 600_000)}.`,
    );
    expect(turnErrorText(new ApiError(429, "rate_limited"))).toBe(
      "You've reached this hospital's limit of questions for now; try again in a few minutes.",
    );
    expect(turnErrorText(new RateLimitedError(0, now), null)).toMatch(
      /try again in a few minutes/,
    );
  });
});
