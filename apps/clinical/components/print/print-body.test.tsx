import { act, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Suspense, useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { QueryCreateIn } from "@/lib/api/contract";
import { FIXTURES } from "@/lib/api/fixtures";
import { SessionProvider, useSession } from "@/lib/session-store";

const notFound = vi.fn();
vi.mock("next/navigation", () => ({ notFound: () => notFound() }));
const getThread = vi.fn(async (): Promise<unknown> => {
  // Interactive consultations switched off: the single answer, as before.
  const { ApiError } = await import("@/lib/api/errors");
  throw new ApiError(404, "not_found");
});
vi.mock("@/lib/api/client", () => ({
  getClient: () => ({
    getResult: async (id: string) =>
      id === "turn-1" ? FIXTURES.review : FIXTURES.high,
    getThread,
  }),
}));
import { PrintBody } from "./print-body";

function Seed() {
  const s = useSession();
  useEffect(() => {
    s.add({
      id: "q1",
      title: "t",
      urgency: "routine",
      createdAt: 1,
      query: {
        question: "q",
        urgency: "routine",
        patient_data: { age: 50, sex: "male", symptoms: ["x"] },
      } as unknown as QueryCreateIn,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return null;
}
const mount = (id = "q1") =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <SessionProvider>
        <Seed />
        <Suspense fallback={null}>
          <PrintBody params={Promise.resolve({ id })} />
        </Suspense>
      </SessionProvider>
    </QueryClientProvider>,
  );

const ui = async (id?: string) => {
  let r!: ReturnType<typeof mount>;
  await act(async () => {
    r = mount(id);
  });
  return r;
};

const print = vi.fn();
beforeEach(() => {
  print.mockClear();
  notFound.mockClear();
  window.print = print;
});
afterEach(() => vi.useRealTimers());

describe("PrintBody", () => {
  it("prints the whole consultation when it is a thread: each turn with its own banner", async () => {
    const { wireThread, wireTurn } = await import("@/tests/thread");
    getThread.mockResolvedValueOnce(
      wireThread(
        [
          wireTurn(0, { query_id: "q1" }),
          wireTurn(1, { question: "And if pregnant?", decision: "ESCALATE" }),
        ],
        { thread_id: "q1" },
      ),
    );
    await ui();
    expect(await screen.findByText("And if pregnant?")).toBeInTheDocument();
    expect(screen.getByText("Asked after: answer 1")).toBeInTheDocument();
    expect(
      screen.getByText("Possible assessment · not verified"),
    ).toBeInTheDocument();
    expect(
      screen.getByText(FIXTURES.high.diagnosis!, { exact: false }),
    ).toBeInTheDocument();
  });

  it("shows the not-found page for a consultation not in this session", async () => {
    await ui("gone");
    expect(notFound).toHaveBeenCalled();
    expect(print).not.toHaveBeenCalled();
  });
  it("links back to the result in the same tab", async () => {
    await ui();
    const back = await screen.findByRole("link", { name: /Back to result/ });
    expect(back).toHaveAttribute("href", "/c/q1");
    expect(back).not.toHaveAttribute("target");
  });
  it("prints once after the delay", async () => {
    await ui();
    await screen.findByRole("link", { name: /Back to result/ });
    await vi.waitFor(() => expect(print).toHaveBeenCalledTimes(1), {
      timeout: 1000,
    });
  });
  it("clears the pending print timer on unmount", async () => {
    const clear = vi.spyOn(globalThis, "clearTimeout");
    const a = await ui();
    await screen.findByRole("link", { name: /Back to result/ });
    const before = clear.mock.calls.length;
    a.unmount();
    expect(clear.mock.calls.length).toBeGreaterThan(before);
    await new Promise((r) => setTimeout(r, 450));
    expect(print).not.toHaveBeenCalled();
  });
});
