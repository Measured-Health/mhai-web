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
const getStatus = vi.fn(async (id: string) => ({
  query_id: id,
  status: "completed",
  progress: 1,
  current_stage: null,
  outcome: "answer",
  thread_id: id,
  turn_no: 0,
}));
const getResult = vi.fn(async (id: string) =>
  id === "turn-1" ? FIXTURES.review : FIXTURES.high,
);
vi.mock("@/lib/api/client", () => ({
  getClient: () => ({ getResult, getThread, getStatus }),
}));
import { PrintBody } from "./print-body";

const seed: { lastTurnNo?: number } = {};
function Seed() {
  const s = useSession();
  useEffect(() => {
    s.add({
      ...seed,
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
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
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
  delete seed.lastTurnNo;
  getResult.mockClear();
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

  describe("never prints part of a consultation as if it were whole", () => {
    const refused = async (text: RegExp) => {
      expect(await screen.findByRole("alert")).toHaveTextContent(text);
      await new Promise((r) => setTimeout(r, 450));
      expect(print).not.toHaveBeenCalled();
      expect(screen.queryByText("Asked after: answer 1")).toBeNull();
      expect(
        screen.getByRole("link", { name: /Back to result/ }),
      ).toHaveAttribute("href", "/c/q1");
    };
    const LATER =
      /This consultation has later questions that couldn't be loaded/;

    it("refuses when a later turn can't be read", async () => {
      const { wireThread, wireTurn } = await import("@/tests/thread");
      getThread.mockResolvedValueOnce(
        wireThread(
          [
            wireTurn(0, { query_id: "q1" }),
            wireTurn(1),
            wireTurn(2, { turn_kind: "chat" }),
          ],
          { thread_id: "q1" },
        ),
      );
      await ui();
      await refused(LATER);
    });

    it("refuses when this session sent a turn the thread doesn't have", async () => {
      const { wireThread, wireTurn } = await import("@/tests/thread");
      seed.lastTurnNo = 2;
      getThread.mockResolvedValueOnce(
        wireThread([wireTurn(0, { query_id: "q1" }), wireTurn(1)], {
          thread_id: "q1",
        }),
      );
      await ui();
      await refused(LATER);
    });

    it("refuses a single answer when the thread is gone (404) but later turns are known", async () => {
      seed.lastTurnNo = 1;
      await ui();
      await refused(LATER);
      expect(getResult).not.toHaveBeenCalled();
    });

    it("refuses when the thread can't be read at all", async () => {
      getThread.mockResolvedValueOnce({ thread_id: "q1", turns: "nope" });
      await ui();
      await refused(/couldn't be loaded in full/);
    });

    it("refuses when a later answer can't be loaded", async () => {
      const { wireThread, wireTurn } = await import("@/tests/thread");
      getResult.mockImplementation(async (id: string) => {
        if (id === "turn-1") throw new Error("offline");
        return FIXTURES.high;
      });
      getThread.mockResolvedValueOnce(
        wireThread([wireTurn(0, { query_id: "q1" }), wireTurn(1)], {
          thread_id: "q1",
        }),
      );
      try {
        await ui();
        await refused(LATER);
      } finally {
        getResult.mockImplementation(async (id: string) =>
          id === "turn-1" ? FIXTURES.review : FIXTURES.high,
        );
      }
    });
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
