import { act, renderHook, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/errors";
import { useAuth } from "../auth/auth-context";
import { AuthTestProvider, TEST_USER } from "@/tests/auth-wrapper";
import { useSession } from "../session-store";
import { ownerId } from "./crypto";
import {
  isRetryableTurnRefusal,
  OutboxProvider,
  useOutbox,
  withTurnLock,
} from "./outbox-context";
import { ToastProvider } from "@mhai/ui/toast";
import { TURN_FAILURE_TEXT, turnFailure } from "./outbox";
import { OutboxIndicator } from "@/components/states/outbox-indicator";

const createQuery = vi.fn();
const sendFeedback = vi.fn();
const createTurn = vi.fn();
vi.mock("@/lib/api/client", () => ({
  getClient: () => ({ createQuery, sendFeedback, createTurn }),
}));
// Lets one test store two waiting turns of a thread, as a tab without the
// lock (an older build) might have done.
const race = { on: false };
vi.mock("./outbox", async (orig) => {
  const real = await orig<typeof import("./outbox")>();
  return {
    ...real,
    turnQueueRefusal: (...a: Parameters<typeof real.turnQueueRefusal>) =>
      race.on ? null : real.turnQueueRefusal(...a),
  };
});
vi.mock("./crypto", async (orig) => {
  const real = await orig<typeof import("./crypto")>();
  return { ...real, ownerId: vi.fn(real.ownerId) };
});
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

const Q = {
  clinical_question: "Central chest pain for 40 minutes. Likely diagnosis?",
  urgency: "urgent" as const,
  patient_data: { age: 54, sex: "male" as const, symptoms: ["Chest pain"] },
};
const wrapper = ({ children }: { children: ReactNode }) => (
  <AuthTestProvider>
    <OutboxProvider>{children}</OutboxProvider>
  </AuthTestProvider>
);
const withShell = ({ children }: { children: ReactNode }) => (
  <AuthTestProvider>
    <ToastProvider>
      <OutboxProvider>
        <OutboxIndicator rail={false} />
        {children}
      </OutboxProvider>
    </ToastProvider>
  </AuthTestProvider>
);
const otherUser = ({ children }: { children: ReactNode }) => (
  <AuthTestProvider user={{ ...TEST_USER, username: "b.other" }}>
    <OutboxProvider>{children}</OutboxProvider>
  </AuthTestProvider>
);
const signedOut = ({ children }: { children: ReactNode }) => (
  <AuthTestProvider user={null}>
    <OutboxProvider>{children}</OutboxProvider>
  </AuthTestProvider>
);
const admin = ({ children }: { children: ReactNode }) => (
  <AuthTestProvider user={{ ...TEST_USER, roles: ["admin"] }}>
    <OutboxProvider>{children}</OutboxProvider>
  </AuthTestProvider>
);
const use = () => ({
  box: useOutbox(),
  session: useSession(),
  auth: useAuth(),
});
let onLine: ReturnType<typeof vi.spyOn>;

beforeEach(async () => {
  createQuery.mockReset();
  sendFeedback.mockReset();
  createTurn.mockReset();
  onLine = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  await new Promise<void>((r) => {
    const req = indexedDB.deleteDatabase("mhai-outbox");
    req.onsuccess = req.onerror = req.onblocked = () => r();
  });
});
afterEach(() => vi.restoreAllMocks());

describe("OutboxProvider: waiting turns (design §4.7)", () => {
  const FOLLOW_UP = {
    kind: "follow_up" as const,
    question: "What if she is pregnant?",
  };

  it("refuses a turn on an unsent question, a busy thread or a second waiting turn", async () => {
    const { result } = renderHook(use, { wrapper });
    await act(async () => {
      await expect(
        result.current.box.queueTurn("local-1", FOLLOW_UP, true),
      ).rejects.toMatchObject({ reason: "root_not_sent" });
      await expect(
        result.current.box.queueTurn("q-root", FOLLOW_UP, false),
      ).rejects.toMatchObject({ reason: "busy" });
      await result.current.box.queueTurn("q-root", FOLLOW_UP, true, "k-1");
      await expect(
        result.current.box.queueTurn("q-root", FOLLOW_UP, true),
      ).rejects.toMatchObject({ reason: "one_waiting" });
    });
    await waitFor(() => expect(result.current.box.items).toHaveLength(1));
  });

  it("sends with its key once online, and counts it as sent for the thread", async () => {
    createTurn.mockResolvedValue({
      query_id: "t-1",
      thread_id: "q-root",
      turn_no: 1,
      status: "queued",
    });
    const { result } = renderHook(use, { wrapper });
    await act(async () => {
      await result.current.box.queueTurn("q-root", FOLLOW_UP, true, "k-1");
    });
    onLine.mockReturnValue(true);
    await act(async () => void window.dispatchEvent(new Event("online")));
    await waitFor(() => expect(result.current.box.items).toHaveLength(0));
    expect(createTurn).toHaveBeenCalledWith("q-root", FOLLOW_UP, {
      idempotencyKey: "k-1",
    });
    expect(result.current.box.sentTurns["q-root"]).toBe(1);
  });

  it("never keeps two waiting turns of a thread, even on concurrent clicks", async () => {
    const { result } = renderHook(use, { wrapper });
    let outcomes: PromiseSettledResult<void>[] = [];
    await act(async () => {
      outcomes = await Promise.allSettled([
        result.current.box.queueTurn("q-root", FOLLOW_UP, true, "k-1"),
        result.current.box.queueTurn("q-root", FOLLOW_UP, true, "k-2"),
        result.current.box.queueTurn("q-root", FOLLOW_UP, true, "k-3"),
      ]);
    });
    expect(outcomes.filter((o) => o.status === "fulfilled")).toHaveLength(1);
    for (const o of outcomes.filter((o) => o.status === "rejected"))
      expect((o as PromiseRejectedResult).reason).toMatchObject({
        reason: "one_waiting",
      });
    await waitFor(() => expect(result.current.box.items).toHaveLength(1));
  });

  it("takes the cross-tab lock (Web Locks) around the check and the add", async () => {
    const names: string[] = [];
    const request = vi.fn(async (name: string, fn: () => Promise<unknown>) => {
      names.push(name);
      return fn();
    });
    Object.defineProperty(navigator, "locks", {
      value: { request },
      configurable: true,
    });
    try {
      await expect(withTurnLock(async () => 7)).resolves.toBe(7);
      const { result } = renderHook(use, { wrapper });
      await act(async () => {
        await result.current.box.queueTurn("q-root", FOLLOW_UP, true);
      });
      // One name for every thread: nothing about the consultation in it.
      expect(names).toEqual(["mhai-outbox-turns", "mhai-outbox-turns"]);
    } finally {
      delete (navigator as { locks?: unknown }).locks;
    }
  });

  it("keeps running queued work after one locked call fails", async () => {
    await expect(
      withTurnLock(async () => {
        throw new Error("x");
      }),
    ).rejects.toThrow("x");
    await expect(withTurnLock(async () => "next")).resolves.toBe("next");
  });

  it("sends only the first of two waiting turns of a thread (another tab raced)", async () => {
    createTurn.mockResolvedValue({
      query_id: "t-1",
      thread_id: "q-root",
      turn_no: 1,
      status: "queued",
    });
    const { result } = renderHook(use, { wrapper });
    race.on = true;
    try {
      await act(async () => {
        await result.current.box.queueTurn("q-root", FOLLOW_UP, true, "k-a");
        await result.current.box.queueTurn("q-root", FOLLOW_UP, true, "k-b");
      });
    } finally {
      race.on = false;
    }
    await waitFor(() => expect(result.current.box.items).toHaveLength(2));
    onLine.mockReturnValue(true);
    act(() => result.current.box.syncNow());
    await waitFor(() => expect(result.current.box.items).toHaveLength(1));
    expect(createTurn).toHaveBeenCalledTimes(1);
    expect(createTurn).toHaveBeenCalledWith("q-root", FOLLOW_UP, {
      idempotencyKey: "k-a",
    });
    expect(result.current.box.items[0]).toMatchObject({
      idempotencyKey: "k-b",
      status: "failed",
    });
  });

  it("treats 409 thread_busy and 409 conflict as not yet, and nothing else", () => {
    expect(isRetryableTurnRefusal(new ApiError(409, "thread_busy"))).toBe(true);
    expect(isRetryableTurnRefusal(new ApiError(409, "conflict"))).toBe(true);
    expect(isRetryableTurnRefusal(new ApiError(409, "thread_closed"))).toBe(
      false,
    );
    expect(isRetryableTurnRefusal(new ApiError(422, "conflict"))).toBe(false);
    expect(isRetryableTurnRefusal(new Error("conflict"))).toBe(false);
  });

  it.each(["thread_busy", "conflict"])(
    "waits and retries on 409 %s",
    async (code) => {
      createTurn
        .mockRejectedValueOnce(new ApiError(409, code))
        .mockResolvedValueOnce({
          query_id: "t-1",
          thread_id: "q-root",
          turn_no: 1,
          status: "queued",
        });
      const { result } = renderHook(use, { wrapper });
      await act(
        async () =>
          void (await result.current.box.queueTurn("q-root", FOLLOW_UP, true)),
      );
      onLine.mockReturnValue(true);
      act(() => result.current.box.syncNow());
      await waitFor(() => expect(createTurn).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(result.current.box.syncing).toBe(false));
      expect(result.current.box.items[0]?.status).toBe("waiting");
      act(() => result.current.box.syncNow());
      await waitFor(() => expect(result.current.box.items).toHaveLength(0));
    },
  );

  it.each([
    [new ApiError(409, "thread_closed"), "thread_closed"],
    [new ApiError(409, "route_unsupported"), "thread_closed"],
    [new ApiError(422, "clarification_mismatch"), "clarification_mismatch"],
    [new ApiError(422, "validation_failed"), "rejected"],
  ])(
    "marks a turn refused with %s as failed (%s), and keeps it",
    async (err, code) => {
      createTurn.mockRejectedValue(err);
      const { result } = renderHook(use, { wrapper });
      await act(
        async () =>
          void (await result.current.box.queueTurn("q-root", FOLLOW_UP, true)),
      );
      onLine.mockReturnValue(true);
      act(() => result.current.box.syncNow());
      await waitFor(() =>
        expect(result.current.box.items[0]?.status).toBe("failed"),
      );
      expect(result.current.box.items[0]?.error).toBe(code);
      // A failed turn no longer blocks a new one on the same thread.
      await act(async () => {
        onLine.mockReturnValue(false);
        await result.current.box.queueTurn("q-root", FOLLOW_UP, true);
      });
    },
  );

  it("stops retrying a turn whose key stays reserved (409 conflict), and says so", async () => {
    createTurn.mockRejectedValue(new ApiError(409, "conflict"));
    const realNow = Date.now.bind(Date);
    let skew = 0;
    vi.spyOn(Date, "now").mockImplementation(() => realNow() + skew);
    const { result } = renderHook(use, { wrapper });
    await act(
      async () =>
        void (await result.current.box.queueTurn("q-root", FOLLOW_UP, true)),
    );
    onLine.mockReturnValue(true);
    const tryOnce = async (n: number) => {
      act(() => result.current.box.syncNow());
      await waitFor(() => expect(createTurn).toHaveBeenCalledTimes(n));
      await waitFor(() => expect(result.current.box.syncing).toBe(false));
    };
    // Four refusals over twelve minutes: still waiting (not enough tries).
    for (let n = 1; n <= 4; n++) {
      await tryOnce(n);
      expect(result.current.box.items[0]?.status).toBe("waiting");
      skew += 4 * 60_000;
    }
    // The fifth, sixteen minutes after the first: given up.
    await tryOnce(5);
    await waitFor(() =>
      expect(result.current.box.items[0]?.status).toBe("failed"),
    );
    expect(result.current.box.items[0]?.error).toBe("stuck");
    expect(TURN_FAILURE_TEXT[turnFailure("stuck")]).toBe(
      "This question couldn't be sent. Open the consultation to try again.",
    );
    // Failed items are never sent again.
    act(() => result.current.box.syncNow());
    await waitFor(() => expect(result.current.box.syncing).toBe(false));
    expect(createTurn).toHaveBeenCalledTimes(5);
  });
});

describe("OutboxProvider", () => {
  it("queues offline, then syncs once online, in order, with each key", async () => {
    createQuery.mockResolvedValue({ query_id: "q-real" });
    sendFeedback.mockResolvedValue({ status: "recorded" });
    const { result } = renderHook(use, { wrapper });
    let localId = "";
    await act(async () => {
      localId = await result.current.box.queueQuery(Q);
      result.current.session.add({
        id: localId,
        title: "Chest pain, 54 M",
        urgency: "urgent",
        createdAt: 1,
        query: Q,
        pending: "waiting",
      });
      await result.current.box.queueFeedback({
        query_id: "q-old",
        action: "validate",
      });
    });
    await waitFor(() => expect(result.current.box.items).toHaveLength(2));
    expect(createQuery).not.toHaveBeenCalled();

    onLine.mockReturnValue(true);
    await act(async () => void window.dispatchEvent(new Event("online")));
    await waitFor(() => expect(result.current.box.items).toHaveLength(0));
    expect(createQuery).toHaveBeenCalledWith(Q, {
      idempotencyKey: expect.any(String),
    });
    expect(sendFeedback).toHaveBeenCalledWith(
      { query_id: "q-old", action: "validate" },
      { idempotencyKey: expect.any(String) },
    );
    expect(createQuery.mock.invocationCallOrder[0]).toBeLessThan(
      sendFeedback.mock.invocationCallOrder[0]!,
    );
    expect(result.current.box.resolved[localId]).toBe("q-real");
    expect(result.current.session.get("q-real")?.pending).toBeUndefined();
    expect(result.current.session.get(localId)).toBeUndefined();
  });

  it("never saves a question linked to a patient on this device", async () => {
    const { result } = renderHook(use, { wrapper });
    await act(async () => {
      await expect(
        result.current.box.queueQuery({
          ...Q,
          patient_id: "6f1c2a01-5e1d-4c3b-9a7e-000000000001",
        }),
      ).rejects.toThrow("never saved on this device");
    });
    expect(result.current.box.items).toEqual([]);
  });

  it("keeps items after a network failure, and marks a rejected one", async () => {
    createQuery
      .mockRejectedValueOnce(new ApiError(0, "network"))
      .mockRejectedValueOnce(new ApiError(422, "validation_failed"));
    const { result } = renderHook(use, { wrapper });
    await act(async () => void (await result.current.box.queueQuery(Q)));
    onLine.mockReturnValue(true);
    await act(async () => void window.dispatchEvent(new Event("online")));
    await waitFor(() => expect(createQuery).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(result.current.box.syncing).toBe(false));
    expect(result.current.box.items[0]?.status).toBe("waiting");
    act(() => result.current.box.syncNow());
    await waitFor(() =>
      expect(result.current.box.items[0]?.status).toBe("failed"),
    );
    expect(createQuery).toHaveBeenCalledTimes(2);
  });

  it("adds a synced question to history when this session never had it", async () => {
    createQuery.mockResolvedValue({ query_id: "q-new" });
    const { result } = renderHook(use, { wrapper });
    await act(async () => void (await result.current.box.queueQuery(Q)));
    onLine.mockReturnValue(true);
    act(() => result.current.box.syncNow());
    await waitFor(() =>
      expect(result.current.session.get("q-new")?.title).toBe(
        "Chest pain, 54 M",
      ),
    );
  });

  it("waits for the owner instead of failing right after sign-in", async () => {
    const { result } = renderHook(use, { wrapper });
    // Called in the same tick as the first render: the owner isn't known yet.
    const p = result.current.box.queueQuery(Q);
    await act(async () => void (await p));
    await waitFor(() => expect(result.current.box.items).toHaveLength(1));
    expect(result.current.box.ready).toBe(true);
    expect(result.current.box.loaded).toBe(true);
  });

  it("keeps items for the same user only, across sign-out", async () => {
    const first = renderHook(use, { wrapper });
    await act(async () => void (await first.result.current.box.queueQuery(Q)));
    await act(() => first.result.current.auth.signOut("idle"));
    expect(first.result.current.box.items).toEqual([]);
    expect(first.result.current.box.ready).toBe(false);
    first.unmount();

    const other = renderHook(use, { wrapper: otherUser });
    await waitFor(() => expect(other.result.current.box.loaded).toBe(true));
    expect(other.result.current.box.items).toEqual([]);
    other.unmount();

    const again = renderHook(use, { wrapper });
    await waitFor(() => expect(again.result.current.box.items).toHaveLength(1));
  });

  it("drops the decrypted items from memory at sign-out", async () => {
    const { result } = renderHook(use, { wrapper });
    await act(async () => void (await result.current.box.queueQuery(Q)));
    await waitFor(() => expect(result.current.box.items).toHaveLength(1));
    await act(() => result.current.auth.signOut("idle"));
    expect(result.current.box.items).toEqual([]);
    // Same user back, owner not known yet: nothing from before may show,
    // because the provider no longer holds it.
    vi.mocked(ownerId).mockImplementationOnce(() => new Promise(() => {}));
    await act(async () => {
      await result.current.auth.signIn(
        "a.reyes@pilot-hospital.example",
        "demo-password",
      );
    });
    expect(result.current.auth.status).toBe("signed_in");
    expect(result.current.box.ready).toBe(false);
    expect(result.current.box.items).toEqual([]);
  });

  it("deletes everything of mine on request", async () => {
    const { result } = renderHook(use, { wrapper });
    await act(async () => void (await result.current.box.queueQuery(Q)));
    await act(() => result.current.box.clearMine());
    expect(result.current.box.items).toEqual([]);
  });

  it("discards one item by its local id", async () => {
    const { result } = renderHook(use, { wrapper });
    let localId = "";
    await act(async () => {
      localId = await result.current.box.queueQuery(Q);
    });
    await waitFor(() => expect(result.current.box.items).toHaveLength(1));
    await act(() => result.current.box.discard(localId));
    expect(result.current.box.items).toEqual([]);
  });

  it("stops a sync for a user who signed out, and never touches the next user's history", async () => {
    let release!: (v: { query_id: string }) => void;
    createQuery.mockImplementationOnce(() => new Promise((r) => (release = r)));
    sendFeedback.mockResolvedValue({ status: "recorded" });
    const { result } = renderHook(use, { wrapper });
    await act(async () => {
      await result.current.box.queueQuery(Q);
      await result.current.box.queueFeedback({
        query_id: "q-old",
        action: "validate",
      });
    });
    onLine.mockReturnValue(true);
    act(() => result.current.box.syncNow());
    await waitFor(() => expect(createQuery).toHaveBeenCalledTimes(1));
    await act(() => result.current.auth.signOut("idle"));
    await act(async () => {
      await result.current.auth.signIn(
        "b.other@pilot-hospital.example",
        "demo-password",
      );
    });
    await waitFor(() => expect(result.current.box.ready).toBe(true));
    await act(async () => {
      release({ query_id: "q-a" });
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(result.current.session.items).toEqual([]);
    expect(result.current.box.resolved).toEqual({});
    expect(result.current.box.items).toEqual([]);
    expect(sendFeedback).not.toHaveBeenCalled();
    expect(createQuery).toHaveBeenCalledTimes(1);
  });

  it("removes rejected feedback and says so once", async () => {
    sendFeedback.mockRejectedValue(new ApiError(422, "validation_failed"));
    const { result } = renderHook(use, { wrapper: withShell });
    await act(async () => {
      await result.current.box.queueFeedback({
        query_id: "a",
        action: "validate",
      });
      await result.current.box.queueFeedback({
        query_id: "b",
        action: "validate",
      });
    });
    onLine.mockReturnValue(true);
    act(() => result.current.box.syncNow());
    await waitFor(() => expect(sendFeedback).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(result.current.box.items).toEqual([]));
    expect(
      await screen.findAllByText(
        "Some feedback couldn't be sent and was removed.",
      ),
    ).toHaveLength(1);
  });

  it("keeps a rejected question as couldn't send, and shows it apart from waiting ones", async () => {
    createQuery.mockRejectedValueOnce(new ApiError(422, "validation_failed"));
    const { result } = renderHook(use, { wrapper: withShell });
    await act(async () => void (await result.current.box.queueQuery(Q)));
    expect(await screen.findByText("1 waiting to send")).toBeInTheDocument();
    onLine.mockReturnValue(true);
    act(() => result.current.box.syncNow());
    await waitFor(() =>
      expect(result.current.box.items[0]?.status).toBe("failed"),
    );
    expect(await screen.findByText("1 couldn't send")).toBeInTheDocument();
    expect(screen.queryByText(/waiting to send/)).toBeNull();
  });

  it("stops on 429 and keeps the item waiting", async () => {
    createQuery.mockRejectedValue(new ApiError(429, "rate_limited"));
    const { result } = renderHook(use, { wrapper });
    await act(async () => {
      await result.current.box.queueQuery(Q);
      await result.current.box.queueQuery(Q);
    });
    onLine.mockReturnValue(true);
    act(() => result.current.box.syncNow());
    await waitFor(() => expect(createQuery).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(result.current.box.syncing).toBe(false));
    expect(result.current.box.items.map((i) => i.status)).toEqual([
      "waiting",
      "waiting",
    ]);
    expect(createQuery).toHaveBeenCalledTimes(1);
  });

  it("sends nothing until first sign-in is finished, then syncs", async () => {
    createQuery.mockResolvedValue({ query_id: "q-real" });
    sendFeedback.mockResolvedValue({ status: "recorded" });
    const { result } = renderHook(use, { wrapper: signedOut });
    await act(async () => {
      await result.current.auth.signIn("new@h.org", "pw");
    });
    expect(result.current.auth.steps).toEqual(["password", "mfa", "terms"]);
    await act(async () => {
      await result.current.box.queueQuery(Q);
      await result.current.box.queueFeedback({
        query_id: "q-old",
        action: "validate",
      });
    });
    await waitFor(() => expect(result.current.box.items).toHaveLength(2));
    onLine.mockReturnValue(true);
    await act(async () => {
      window.dispatchEvent(new Event("online"));
      result.current.box.syncNow();
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(createQuery).not.toHaveBeenCalled();
    expect(sendFeedback).not.toHaveBeenCalled();
    expect(result.current.box.items).toHaveLength(2);
    act(() => result.current.auth.completeStep("terms"));
    act(() => result.current.auth.completeStep("password"));
    await act(async () => void (await new Promise((r) => setTimeout(r, 50))));
    expect(createQuery).not.toHaveBeenCalled();
    act(() => result.current.auth.completeStep("mfa"));
    await waitFor(() => expect(result.current.box.items).toEqual([]));
    expect(createQuery).toHaveBeenCalledTimes(1);
    expect(sendFeedback).toHaveBeenCalledTimes(1);
  });

  it("never sends for someone who isn't a clinician", async () => {
    const { result } = renderHook(use, { wrapper: admin });
    await act(async () => void (await result.current.box.queueQuery(Q)));
    await waitFor(() => expect(result.current.box.items).toHaveLength(1));
    onLine.mockReturnValue(true);
    await act(async () => {
      window.dispatchEvent(new Event("online"));
      result.current.box.syncNow();
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(createQuery).not.toHaveBeenCalled();
    expect(result.current.box.items).toHaveLength(1);
    expect(result.current.box.items[0]?.status).toBe("waiting");
  });

  it("keeps feedback on a 403 and stops until the next try", async () => {
    sendFeedback.mockRejectedValue(new ApiError(403, "forbidden"));
    const { result } = renderHook(use, { wrapper: withShell });
    await act(async () => {
      await result.current.box.queueFeedback({
        query_id: "a",
        action: "validate",
      });
      await result.current.box.queueQuery(Q);
    });
    onLine.mockReturnValue(true);
    act(() => result.current.box.syncNow());
    await waitFor(() => expect(sendFeedback).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(result.current.box.syncing).toBe(false));
    await act(async () => void (await new Promise((r) => setTimeout(r, 50))));
    expect(createQuery).not.toHaveBeenCalled();
    expect(result.current.box.items.map((i) => i.status)).toEqual([
      "waiting",
      "waiting",
    ]);
    expect(screen.queryByText(/couldn't be sent and was removed/)).toBeNull();
  });

  it("keeps a question waiting on a 403", async () => {
    createQuery.mockRejectedValue(new ApiError(403, "forbidden"));
    const { result } = renderHook(use, { wrapper });
    let localId = "";
    await act(async () => {
      localId = await result.current.box.queueQuery(Q);
      result.current.session.add({
        id: localId,
        title: "Chest pain, 54 M",
        urgency: "urgent",
        createdAt: 1,
        query: Q,
        pending: "waiting",
      });
    });
    onLine.mockReturnValue(true);
    act(() => result.current.box.syncNow());
    await waitFor(() => expect(createQuery).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(result.current.box.syncing).toBe(false));
    await act(async () => void (await new Promise((r) => setTimeout(r, 50))));
    expect(result.current.box.items[0]?.status).toBe("waiting");
    expect(result.current.session.get(localId)?.pending).toBe("waiting");
  });

  it("is inert outside the provider", async () => {
    const { result } = renderHook(() => useOutbox());
    expect(result.current).toMatchObject({
      items: [],
      resolved: {},
      syncing: false,
      loaded: true,
      ready: false,
    });
    await expect(result.current.queueQuery(Q)).rejects.toThrow("Not signed in");
  });
});
