import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import { SessionProvider, useSession } from "./session-store";

const status = vi.fn();
const result = vi.fn();
const feedback = vi.fn();
const create = vi.fn() as Mock<
  (q?: unknown, o?: { idempotencyKey?: string }) => Promise<unknown>
>;
create.mockResolvedValue({ query_id: "q1" });
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));
vi.mock("./api/client", () => ({
  getClient: () => ({
    getStatus: status,
    getResult: result,
    createQuery: create,
    sendFeedback: feedback,
  }),
}));
import { ApiError } from "./api/errors";
import {
  useFeedback,
  useQueryStatus,
  useResult,
  useSubmitQuery,
} from "./queries";
import { AuthTestProvider } from "@/tests/auth-wrapper";
import { OutboxProvider, useOutbox } from "./offline/outbox-context";

const makeClient = () =>
  new QueryClient({ defaultOptions: { queries: { retry: false } } });
function wrapWith(client: QueryClient) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={client}>
        <SessionProvider>{children}</SessionProvider>
      </QueryClientProvider>
    );
  };
}
const wrap = wrapWith(makeClient());

describe("useQueryStatus", () => {
  beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
  afterEach(() => {
    vi.useRealTimers();
    status.mockReset();
    vi.restoreAllMocks();
  });

  it("stops polling once the job fails", async () => {
    status.mockResolvedValue({
      query_id: "q1",
      status: "failed",
      progress: 0.5,
      current_stage: null,
      error_code: "pipeline_timeout",
    });
    const { result } = renderHook(() => useQueryStatus("q1"), {
      wrapper: wrap,
    });
    await waitFor(() => expect(result.current.status).toBe("failed"));
    const calls = status.mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6000);
    });
    expect(status.mock.calls.length).toBe(calls);
  });

  it("marks a job stalled when progress does not move, then stops polling", async () => {
    status.mockResolvedValue({
      query_id: "q1",
      status: "processing",
      progress: 0.3,
      current_stage: "generation",
    });
    const { result } = renderHook(
      () => useQueryStatus("q1", { stallMs: 5000 }),
      { wrapper: wrap },
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(7000);
    });
    expect(result.current.stalled).toBe(true);
    const calls = status.mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6000);
    });
    expect(status.mock.calls.length).toBe(calls);
  });
});

describe("useQueryStatus live progress (core 1.50.0)", () => {
  beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
  afterEach(() => {
    vi.useRealTimers();
    status.mockReset();
    vi.restoreAllMocks();
  });

  it("reads activity and the queue place through the readers", async () => {
    status.mockResolvedValue({
      query_id: "q1",
      status: "processing",
      progress: 0.6,
      current_stage: "hga_verification",
      activity: { step: "checking_claims", done: 4, total: 9 },
      queue_ahead: null,
    });
    const { result } = renderHook(() => useQueryStatus("q1"), {
      wrapper: wrapWith(makeClient()),
    });
    await waitFor(() =>
      expect(result.current.activity).toEqual({
        step: "checking_claims",
        done: 4,
        total: 9,
      }),
    );
    expect(result.current.queueAhead).toBeNull();
  });

  it("drops an off-shape activity (fail closed)", async () => {
    status.mockResolvedValue({
      query_id: "q1",
      status: "processing",
      progress: 0.6,
      current_stage: "generation",
      activity: { step: "Synthetic draft sentence.", done: null, total: null },
    });
    const { result } = renderHook(() => useQueryStatus("q1"), {
      wrapper: wrapWith(makeClient()),
    });
    await waitFor(() => expect(result.current.status).toBe("processing"));
    expect(result.current.activity).toBeNull();
  });

  it("polls every 2 s while running with activity, even after 2 minutes", async () => {
    status.mockResolvedValue({
      query_id: "q1",
      status: "processing",
      progress: 0.3,
      current_stage: "generation",
      activity: { step: "writing", done: null, total: null },
    });
    renderHook(() => useQueryStatus("q1", { stallMs: 600_000 }), {
      wrapper: wrapWith(makeClient()),
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(130_000);
    });
    const before = status.mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(status.mock.calls.length - before).toBeGreaterThanOrEqual(4);
  });

  it("never stalls while queued at a known place, and keeps polling every 5 s", async () => {
    status.mockResolvedValue({
      query_id: "q1",
      status: "queued",
      progress: 0,
      current_stage: null,
      activity: null,
      queue_ahead: 3,
    });
    const { result } = renderHook(() => useQueryStatus("q1"), {
      wrapper: wrapWith(makeClient()),
    });
    await waitFor(() => expect(result.current.queueAhead).toBe(3));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(150_000);
    });
    expect(result.current.stalled).toBe(false);
    expect(result.current.failed).toBe(false);
    const before = status.mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000);
    });
    expect(status.mock.calls.length - before).toBeGreaterThanOrEqual(3);
  });

  it("still stalls when queued with no known place", async () => {
    status.mockResolvedValue({
      query_id: "q1",
      status: "queued",
      progress: 0,
      current_stage: null,
    });
    const { result } = renderHook(
      () => useQueryStatus("q1", { stallMs: 5000 }),
      { wrapper: wrapWith(makeClient()) },
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(7000);
    });
    expect(result.current.stalled).toBe(true);
  });

  it("still stalls when running without progress", async () => {
    status.mockResolvedValue({
      query_id: "q1",
      status: "processing",
      progress: 0.3,
      current_stage: "generation",
      activity: { step: "writing", done: null, total: null },
      queue_ahead: null,
    });
    const { result } = renderHook(
      () => useQueryStatus("q1", { stallMs: 5000 }),
      { wrapper: wrapWith(makeClient()) },
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(7000);
    });
    expect(result.current.stalled).toBe(true);
  });

  it("counts a move up the queue as progress for the stall rule", async () => {
    let ahead = 3;
    status.mockImplementation(async () => ({
      query_id: "q1",
      status: "queued",
      progress: 0,
      current_stage: null,
      activity: null,
      queue_ahead: ahead,
    }));
    const { result } = renderHook(
      () => useQueryStatus("q1", { stallMs: 12_000 }),
      { wrapper: wrapWith(makeClient()) },
    );
    await waitFor(() => expect(result.current.queueAhead).toBe(3));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6000);
    });
    ahead = 2;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6000);
    });
    expect(result.current.queueAhead).toBe(2);
    expect(result.current.stalled).toBe(false);
  });
});

describe("useQueryStatus stall reset and id change", () => {
  beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
  afterEach(() => {
    vi.useRealTimers();
    status.mockReset();
    vi.restoreAllMocks();
  });

  it("resets the stall clock when progress moves", async () => {
    status.mockResolvedValue({
      query_id: "q1",
      status: "processing",
      progress: 0.3,
      current_stage: "generation",
    });
    const { result } = renderHook(
      () => useQueryStatus("q1", { stallMs: 5000 }),
      { wrapper: wrapWith(makeClient()) },
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    // The 2 s poll at t=4 s picks up the new progress.
    status.mockResolvedValue({
      query_id: "q1",
      status: "processing",
      progress: 0.4,
      current_stage: "generation",
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4000);
    });
    expect(result.current.progress).toBe(0.4);
    expect(result.current.stalled).toBe(false);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(result.current.stalled).toBe(true);
  });

  it("does not carry a stall over to a new id", async () => {
    status.mockResolvedValue({
      query_id: "q1",
      status: "processing",
      progress: 0.3,
      current_stage: "generation",
    });
    const { result, rerender } = renderHook(
      ({ id }) => useQueryStatus(id, { stallMs: 5000 }),
      { wrapper: wrapWith(makeClient()), initialProps: { id: "q1" } },
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(7000);
    });
    expect(result.current.stalled).toBe(true);
    rerender({ id: "q2" });
    expect(result.current.stalled).toBe(false);
    const calls = status.mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2500);
    });
    expect(status.mock.calls.length).toBeGreaterThan(calls);
    expect(result.current.stalled).toBe(false);
  });
});

describe("session clear", () => {
  it("also drops cached results from the query cache", async () => {
    const client = makeClient();
    client.setQueryData(["result", "q1"], { query_id: "q1" });
    const { result } = renderHook(() => useSession(), {
      wrapper: wrapWith(client),
    });
    expect(client.getQueryData(["result", "q1"])).toBeDefined();
    act(() => result.current.clear());
    expect(client.getQueryData(["result", "q1"])).toBeUndefined();
  });

  it("starts the demo's sample alerts afresh for the next person (F7)", async () => {
    vi.stubEnv("NEXT_PUBLIC_USE_MOCK", "true");
    try {
      const { getAlertsClient } = await import("./api/alerts");
      const before = getAlertsClient();
      expect(getAlertsClient()).toBe(before);
      const { result } = renderHook(() => useSession(), {
        wrapper: wrapWith(makeClient()),
      });
      act(() => result.current.clear());
      expect(getAlertsClient()).not.toBe(before);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe("useSubmitQuery", () => {
  afterEach(() => vi.restoreAllMocks());
  it("adds the consultation to the in-memory session, not storage", async () => {
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    const { result } = renderHook(
      () => ({ submit: useSubmitQuery(), session: useSession() }),
      { wrapper: wrap },
    );
    await act(() =>
      result.current.submit.mutateAsync({
        patient_data: {
          age: 54,
          sex: "male",
          symptoms: ["Chest pain", "Sweating"],
        },
        clinical_question: "q".repeat(12),
        urgency: "urgent",
      }),
    );
    expect(result.current.session.items[0]).toMatchObject({
      id: "q1",
      title: "Chest pain, 54 M",
      urgency: "urgent",
    });
    expect(setItem).not.toHaveBeenCalled();
    expect(window.localStorage.length + window.sessionStorage.length).toBe(0);
  });
});

describe("offline time and retried writes", () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    create.mockClear();
  });
  afterEach(() => {
    vi.useRealTimers();
    status.mockReset();
    vi.restoreAllMocks();
  });

  it("never counts time spent offline towards the stall", async () => {
    const onLine = vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
    status.mockResolvedValue({
      query_id: "q1",
      status: "processing",
      progress: 0.3,
      current_stage: "generation",
    });
    const { result } = renderHook(() => useQueryStatus("q1"), {
      wrapper: wrapWith(makeClient()),
    });
    const advance = (ms: number) =>
      act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
      });
    await advance(10_000);
    onLine.mockReturnValue(false);
    act(() => void window.dispatchEvent(new Event("offline")));
    await advance(5 * 60_000);
    expect(result.current.stalled).toBe(false);
    onLine.mockReturnValue(true);
    act(() => void window.dispatchEvent(new Event("online")));
    await advance(60_000);
    expect(result.current.stalled).toBe(false);
    await advance(61_000);
    expect(result.current.stalled).toBe(true);
  });

  it("reuses one idempotency key across the retries of a submit", async () => {
    create
      .mockRejectedValueOnce(new ApiError(0, "network"))
      .mockRejectedValueOnce(new ApiError(0, "network"));
    const { result } = renderHook(() => useSubmitQuery(), {
      wrapper: wrapWith(makeClient()),
    });
    const q = {
      patient_data: { age: 54, sex: "male", symptoms: ["Chest pain"] },
      clinical_question: "q".repeat(12),
      urgency: "urgent",
    } as never;
    await act(async () => {
      const p = result.current.mutateAsync(q);
      await vi.advanceTimersByTimeAsync(30_000);
      await p;
    });
    expect(create).toHaveBeenCalledTimes(3);
    const keys = create.mock.calls.map((c) => c[1]?.idempotencyKey);
    expect(new Set(keys).size).toBe(1);
    expect(keys[0]).toEqual(expect.any(String));
  });
});

describe("questions and feedback saved offline", () => {
  afterEach(() => {
    status.mockReset();
    result.mockReset();
    feedback.mockReset();
    vi.restoreAllMocks();
  });

  it("never asks the server about a local id", async () => {
    const { result: r } = renderHook(
      () => ({
        st: useQueryStatus("local-1"),
        res: useResult("local-1", true),
      }),
      { wrapper: wrap },
    );
    await act(async () => {
      await new Promise((t) => setTimeout(t, 50));
    });
    expect(status).not.toHaveBeenCalled();
    expect(result).not.toHaveBeenCalled();
    expect(r.current.st.status).toBeUndefined();
  });

  it("queues feedback while offline and reports it as queued", async () => {
    await new Promise<void>((r) => {
      const req = indexedDB.deleteDatabase("mhai-outbox");
      req.onsuccess = req.onerror = req.onblocked = () => r();
    });
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    const { result: r } = renderHook(
      () => ({ fb: useFeedback(), box: useOutbox() }),
      {
        wrapper: ({ children }: { children: ReactNode }) => (
          <AuthTestProvider>
            <OutboxProvider>{children}</OutboxProvider>
          </AuthTestProvider>
        ),
      },
    );
    let out: unknown;
    await act(async () => {
      out = await r.current.fb.mutateAsync({
        query_id: "q1",
        action: "validate",
      });
    });
    expect(out).toEqual({ status: "queued" });
    expect(feedback).not.toHaveBeenCalled();
    await waitFor(() => expect(r.current.box.items).toHaveLength(1));
  });
  const outboxWrap = ({ children }: { children: ReactNode }) => (
    <AuthTestProvider>
      <OutboxProvider>{children}</OutboxProvider>
    </AuthTestProvider>
  );
  const freshOutbox = () =>
    new Promise<void>((r) => {
      const req = indexedDB.deleteDatabase("mhai-outbox");
      req.onsuccess = req.onerror = req.onblocked = () => r();
    });

  it.each([
    ["a network error", new ApiError(0, "network")],
    ["a timeout", new ApiError(408, "timeout")],
    ["a server error", new ApiError(503, "unavailable")],
  ])(
    "online but %s: saves feedback under the same key instead of failing",
    async (_, err) => {
      await freshOutbox();
      feedback.mockRejectedValue(err);
      const key = `key-${err.status}`;
      vi.spyOn(crypto, "randomUUID").mockReturnValueOnce(
        key as ReturnType<typeof crypto.randomUUID>,
      );
      const { result: r } = renderHook(
        () => ({ fb: useFeedback(), box: useOutbox() }),
        { wrapper: outboxWrap },
      );
      let out: unknown;
      await act(async () => {
        out = await r.current.fb.mutateAsync({
          query_id: "q1",
          action: "validate",
        });
      });
      expect(out).toEqual({ status: "queued" });
      expect(feedback.mock.calls.map((c) => c[1])).toContainEqual({
        idempotencyKey: key,
      });
      await waitFor(() =>
        expect(r.current.box.items.some((i) => i.idempotencyKey === key)).toBe(
          true,
        ),
      );
    },
  );

  it("online and rejected (4xx): shows the error, saves nothing", async () => {
    await freshOutbox();
    feedback.mockRejectedValue(new ApiError(422, "invalid"));
    const { result: r } = renderHook(
      () => ({ fb: useFeedback(), box: useOutbox() }),
      { wrapper: outboxWrap },
    );
    await act(async () => {
      await r.current.fb
        .mutateAsync({ query_id: "q1", action: "validate" })
        .catch(() => {});
    });
    await waitFor(() => expect(r.current.fb.isError).toBe(true));
    expect(r.current.box.items).toHaveLength(0);
  });
});

describe("contract v1.2.0: status mapping", () => {
  beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
  afterEach(() => {
    vi.useRealTimers();
    status.mockReset();
  });
  const st = (s: string, extra: object = {}) => ({
    query_id: "q1",
    status: s,
    progress: 0.2,
    current_stage: null,
    ...extra,
  });

  it.each([
    ["queued", false],
    ["processing", false],
    ["completed", false],
    ["failed", true],
  ])("%s → failed: %s", async (s, failed) => {
    status.mockResolvedValue(st(s));
    const { result } = renderHook(() => useQueryStatus("q1"), {
      wrapper: wrapWith(makeClient()),
    });
    await waitFor(() => expect(result.current.status).toBe(s));
    expect(result.current.failed).toBe(failed);
  });

  it.each([
    [{ error_code: "cancelled" }],
    [{ error_code: "pipeline_timeout" }],
    [{}],
  ])("failed with %j is the failed view", async (extra) => {
    status.mockResolvedValue(st("failed", extra));
    const { result } = renderHook(() => useQueryStatus("q1"), {
      wrapper: wrapWith(makeClient()),
    });
    await waitFor(() => expect(result.current.failed).toBe(true));
  });

  it("an unknown status is the failed view at once (fail closed) and polling stops", async () => {
    status.mockResolvedValue(st("archived"));
    const { result } = renderHook(() => useQueryStatus("q1"), {
      wrapper: wrapWith(makeClient()),
    });
    await waitFor(() => expect(result.current.failed).toBe(true));
    expect(result.current.status).toBe("failed");
    const calls = status.mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6000);
    });
    expect(status.mock.calls.length).toBe(calls);
  });

  it.each([
    [405, "method_not_allowed"],
    [413, "payload_too_large"],
  ])(
    "%s %s on status is not retried and is the failed view",
    async (code, name) => {
      status.mockRejectedValue(new ApiError(code, name));
      const { result } = renderHook(() => useQueryStatus("q1"), {
        wrapper: wrapWith(makeClient()),
      });
      await waitFor(() => expect(result.current.failed).toBe(true));
      expect(status).toHaveBeenCalledTimes(1);
    },
  );

  it("503 unavailable is retried as transient, then is the failed view", async () => {
    status.mockRejectedValue(new ApiError(503, "unavailable"));
    const { result } = renderHook(() => useQueryStatus("q1"), {
      wrapper: wrapWith(makeClient()),
    });
    // Retries back off with jitter: move the clock on until they give up,
    // however late the first call started (no fixed real-time wait).
    // (A loop, not waitFor: waitFor's own timeout runs on the faked clock.)
    for (let i = 0; i < 30 && !result.current.failed; i++)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5_000);
      });
    expect(result.current.failed).toBe(true);
    expect(status.mock.calls.length).toBeGreaterThan(1);
  });
});
