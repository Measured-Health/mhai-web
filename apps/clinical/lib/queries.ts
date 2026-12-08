"use client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { getClient } from "./api/client";
import type { FeedbackIn, FeedbackOut, QueryCreateIn } from "./api/contract";
import { refreshCorrections } from "./correction-queries";
import {
  isTransient,
  pollDelay,
  retryDelay,
  shouldRetry,
  useNetwork,
} from "@mhai/api-client/network";
import { useOutbox } from "./offline/outbox-context";
import { isLocalId } from "./offline/outbox";
import { titleFor, useSession } from "./session-store";
import { movementKey, readActivity, readQueueAhead } from "./activity";
import { ApiError } from "./api/errors";
import { isRateLimited, RateLimitedError } from "@mhai/api-client/errors";
import type { ClarificationRating, TurnCreateIn } from "./api/thread-contract";
import { TurnQueueError } from "./offline/outbox";
import { readOutcome, readThread, type Thread } from "./thread/read";
import { CLARIFICATION_PENDING, clock } from "./thread/wording";

export function useSubmitQuery() {
  const session = useSession();
  const m = useMutation({
    mutationFn: ({ q, key }: { q: QueryCreateIn; key: string }) =>
      getClient().createQuery(q, { idempotencyKey: key }),
    // Same key on every retry: the API answers a repeat with the first result.
    retry: (n, e) => shouldRetry(n, e),
    retryDelay,
    onSuccess: ({ query_id }, { q }) =>
      session.add({
        id: query_id,
        title: titleFor(q),
        urgency: q.urgency,
        createdAt: Date.now(),
        query: q,
      }),
  });
  return {
    ...m,
    mutate: (q: QueryCreateIn, options?: Parameters<typeof m.mutate>[1]) =>
      m.mutate({ q, key: crypto.randomUUID() }, options),
    mutateAsync: (
      q: QueryCreateIn,
      options?: Parameters<typeof m.mutateAsync>[1],
    ) => m.mutateAsync({ q, key: crypto.randomUUID() }, options),
  };
}

const KNOWN_STATUS: ReadonlySet<string> = new Set([
  "queued",
  "processing",
  "completed",
  "failed",
]);

export function useQueryStatus(
  id: string,
  { stallMs = 120_000 }: { stallMs?: number } = {},
) {
  // Keyed by id so a reused hook instance never carries a stall to a new query.
  const [stalledId, setStalledId] = useState<string | null>(null);
  const stalled = stalledId === id;
  // Written only inside effects (react-hooks/purity and refs rules).
  const last = useRef<{ id: string; p: string; at: number } | null>(null);
  const startedAt = useRef<number | null>(null);
  const net = useNetwork();
  const q = useQuery({
    queryKey: ["status", id],
    queryFn: () => getClient().getStatus(id),
    // A question saved offline isn't on the server yet.
    enabled: !isLocalId(id),
    refetchInterval: (query) => {
      const s = query.state.data?.status;
      if (
        s === "completed" ||
        s === "failed" ||
        (s !== undefined && !KNOWN_STATUS.has(s)) ||
        stalled ||
        !net.online
      )
        return false;
      // Core 1.50.0: live progress. Every 2 s while the pipeline reports a
      // step, every 5 s while queued with a known place (queues move in
      // minutes); 5 s at least on a slow or data-saving connection.
      const d = query.state.data;
      const floor = net.slow || net.saveData ? 5_000 : 0;
      if (readActivity(s, d?.activity) !== null) return Math.max(2_000, floor);
      if (readQueueAhead(s, d?.queue_ahead) !== null)
        return Math.max(5_000, floor);
      return pollDelay(Date.now() - (startedAt.current ?? Date.now()), net);
    },
    retry: (n, e) => shouldRetry(n, e),
    retryDelay,
    gcTime: 0,
  });
  useEffect(() => {
    startedAt.current = Date.now();
  }, [id]);
  // Time spent offline never counts towards the stall.
  useEffect(() => {
    if (net.online && last.current) last.current.at = Date.now();
  }, [net.online]);
  const progress = q.data?.progress ?? 0;
  // Fail closed: a status this app doesn't know is the failed view, never
  // "analysing" for ever.
  const raw = q.data?.status;
  const status =
    raw === undefined || KNOWN_STATUS.has(raw) ? raw : ("failed" as const);
  // Read through the fail-closed readers: anything off-shape is null and the
  // screen stays as before (lib/activity.ts).
  const activity = readActivity(raw, q.data?.activity);
  const queueAhead = readQueueAhead(raw, q.data?.queue_ahead);
  // Any movement the server reports (progress, step, count, queue place)
  // restarts the stall clock.
  const moved = `${progress}|${movementKey(activity, queueAhead)}`;
  const waitingInQueue = status === "queued" && queueAhead !== null;
  useEffect(() => {
    if (
      last.current === null ||
      last.current.id !== id ||
      moved !== last.current.p
    )
      last.current = { id, p: moved, at: Date.now() };
    const t = setInterval(() => {
      // Offline ticks never count, nor do ticks while the server says the
      // question is waiting in the queue at a known place (core 1.50.0): the
      // server is answering, the question is just behind others. Keep
      // pushing the progress time forward. Core's deadline sweep still
      // fails a question that waits too long.
      if (!net.online || waitingInQueue) {
        if (last.current) last.current.at = Date.now();
        return;
      }
      if (
        last.current &&
        Date.now() - last.current.at >= stallMs &&
        status !== "completed" &&
        status !== "failed"
      )
        setStalledId(id);
    }, 1000);
    return () => clearInterval(t);
  }, [id, moved, stallMs, status, net.online, waitingInQueue]);
  return {
    status,
    progress,
    stage: q.data?.current_stage ?? null,
    activity,
    queueAhead,
    stalled,
    error: q.error,
    /**
     * Core 1.51.0: `answer`, `needs_info` (no result: the thread holds the
     * request for details), `unknown` (the failed view) or null before
     * completion. An older core's completed question is an answer.
     */
    outcome: readOutcome(raw, q.data?.outcome),
    /**
     * Core 1.51.0: the consultation this question is a turn of, and its
     * number (0 for a first question). Null from an older core or when off.
     */
    threadId: typeof q.data?.thread_id === "string" ? q.data.thread_id : null,
    turnNo:
      Number.isInteger(q.data?.turn_no) && (q.data?.turn_no ?? -1) >= 0
        ? (q.data!.turn_no as number)
        : null,
    /** The failed view: failed, stalled, or the status call gave up. */
    failed: status === "failed" || stalled || q.isError,
  };
}

export function useResult(id: string, enabled: boolean) {
  return useQuery({
    queryKey: ["result", id],
    queryFn: () => getClient().getResult(id),
    enabled: enabled && !isLocalId(id),
    staleTime: Infinity,
    gcTime: 30 * 60_000,
  });
}

export function useFeedback() {
  const outbox = useOutbox();
  const qc = useQueryClient();
  const m = useMutation({
    mutationFn: async ({
      f,
      key,
    }: {
      f: FeedbackIn;
      key: string;
    }): Promise<FeedbackOut> => {
      // Offline: saved on this device (encrypted) and sent once back online.
      if (!navigator.onLine) {
        await outbox.queueFeedback(f);
        return { status: "queued" };
      }
      try {
        return await getClient().sendFeedback(f, { idempotencyKey: key });
      } catch (e) {
        // A weak connection (network error, timeout, rate limit or a server
        // error): save it on this device under the same key, so a send that
        // did reach the server isn't counted twice. The outbox keeps trying.
        // Anything else (a 4xx) won't change on retry: show the error.
        if (!isTransient(e)) throw e;
        await outbox.queueFeedback(f, key);
        return { status: "queued" };
      }
    },
    // The default ("online") pauses an offline mutation before mutationFn
    // runs, so the outbox branch above would never be reached.
    networkMode: "always",
    // The outbox retries, so the clinician isn't left waiting on backoff.
    retry: false,
    // A sent correction shows in My corrections; a queued one isn't sent yet.
    onSuccess: (r) => {
      if (r.status !== "queued") void refreshCorrections(qc);
    },
  });
  return {
    ...m,
    mutate: (f: FeedbackIn, options?: Parameters<typeof m.mutate>[1]) =>
      m.mutate({ f, key: crypto.randomUUID() }, options),
    mutateAsync: (
      f: FeedbackIn,
      options?: Parameters<typeof m.mutateAsync>[1],
    ) => m.mutateAsync({ f, key: crypto.randomUUID() }, options),
  };
}

/**
 * The consultation as a thread (core 1.51.0), read through `readThread`.
 * Polls while a turn is in flight, backing off as `useQueryStatus` does.
 * `unavailable`: the feature is off for this hospital or deployment (404),
 * so the screen is today's single answer. `failed`: a reply that couldn't be
 * read, or the call gave up.
 */
export function useThread(rootId: string, enabled: boolean) {
  const net = useNetwork();
  const startedAt = useRef<number | null>(null);
  const q = useQuery({
    queryKey: ["thread", rootId],
    queryFn: async (): Promise<Thread | "unavailable" | null> => {
      try {
        return readThread(await getClient().getThread(rootId));
      } catch (e) {
        if (e instanceof ApiError && e.status === 404) return "unavailable";
        throw e;
      }
    },
    enabled: enabled && !isLocalId(rootId),
    refetchInterval: (query) => {
      const d = query.state.data;
      if (!d || d === "unavailable" || d.state !== "busy" || !net.online)
        return false;
      return pollDelay(Date.now() - (startedAt.current ?? Date.now()), net);
    },
    retry: (n, e) => shouldRetry(n, e),
    retryDelay,
    // The clinician's own words: memory only, and only while on screen.
    gcTime: 0,
  });
  const busy = q.data && q.data !== "unavailable" && q.data.state === "busy";
  useEffect(() => {
    if (busy) startedAt.current = Date.now();
  }, [busy]);
  return {
    thread: q.data && q.data !== "unavailable" ? q.data : null,
    unavailable: q.data === "unavailable",
    failed: q.isError || q.data === null,
    loading: q.isPending && q.fetchStatus !== "idle",
    /** A read is under way (a refetch included). */
    fetching: q.fetchStatus === "fetching",
    refetch: q.refetch,
  };
}

/**
 * Sends a turn. Offline, or on a weak connection, it waits on this device
 * (encrypted, the same key) when the outbox allows it (design §4.7); the
 * caller says whether the thread's latest turn is finished.
 */
export function useCreateTurn(rootId: string) {
  const outbox = useOutbox();
  const qc = useQueryClient();
  const { noteTurn } = useSession();
  const m = useMutation({
    mutationFn: async ({
      t,
      key,
      latestFinished,
    }: {
      t: TurnCreateIn;
      key: string;
      latestFinished: boolean;
    }): Promise<{ status: "queued_here" | "sent"; queryId?: string }> => {
      if (!navigator.onLine) {
        await outbox.queueTurn(rootId, t, latestFinished, key);
        return { status: "queued_here" };
      }
      try {
        const r = await getClient().createTurn(rootId, t, {
          idempotencyKey: key,
        });
        // The consultation now has this turn: a thread read later without
        // it is missing turns.
        noteTurn(rootId, r.turn_no);
        return { status: "sent", queryId: r.query_id };
      } catch (e) {
        // A limit reached isn't a weak connection: say so, never keep it
        // here as if offline (doctors' evaluation, 3 Dec).
        if (!isTransient(e) || isRateLimited(e)) throw e;
        await outbox.queueTurn(rootId, t, latestFinished, key);
        return { status: "queued_here" };
      }
    },
    networkMode: "always",
    retry: false,
    onSettled: () => qc.invalidateQueries({ queryKey: ["thread", rootId] }),
  });
  return {
    ...m,
    send: (
      t: TurnCreateIn,
      latestFinished: boolean,
      options?: Parameters<typeof m.mutate>[1],
    ) => m.mutate({ t, key: crypto.randomUUID(), latestFinished }, options),
  };
}

/** A first question refused at the hospital's questions in progress (429). */
export const QUESTION_LIMIT_TEXT =
  "Too many questions are being answered at this hospital right now. Wait a minute and send it again. Your answers are still here.";

/**
 * The words for a question refused for a limit: the hospital's limit an
 * hour and when to try again, when core said them.
 */
export function rateLimitText(
  e: unknown,
  perHour: number | null = null,
): string {
  const at = e instanceof RateLimitedError ? e.at : null;
  const limit =
    perHour !== null
      ? `You've reached this hospital's limit of ${perHour} questions per hour`
      : "You've reached this hospital's limit of questions for now";
  return at !== null
    ? `${limit}; try again after ${clock(at)}.`
    : `${limit}; try again in a few minutes.`;
}

/** The plain words for a turn that wasn't sent. */
export function turnErrorText(
  e: unknown,
  perHour: number | null = null,
): string {
  if (e instanceof TurnQueueError)
    return e.reason === "root_not_sent"
      ? "Send the question first."
      : e.reason === "one_waiting"
        ? "A follow-up is already waiting to send. Wait for its answer first."
        : "MHAI is checking the previous answer.";
  if (e instanceof ApiError) {
    if (e.code === "thread_busy" || (e.status === 409 && e.code === "conflict"))
      return "MHAI is checking the previous answer. Try again when it's done.";
    if (
      e.code === "thread_closed" ||
      e.code === "route_unsupported" ||
      e.status === 404
    )
      return "This consultation can't take more questions. Start a new one?";
    if (e.code === "clarification_pending") return CLARIFICATION_PENDING;
    if (e.code === "clarification_mismatch")
      return "The details requested have changed or were already sent. The consultation has been reloaded: answer again.";
    if (e.status === 429) return rateLimitText(e, perHour);
    if (e.code === "validation_failed")
      return "Check what you typed and try again.";
  }
  return "Couldn't send. Check your connection and try again.";
}

/** "Was this needed? Yes / No" on a request for details. */
export function useRateClarification(rootId: string) {
  const qc = useQueryClient();
  const m = useMutation({
    mutationFn: ({
      id,
      rating,
      key,
    }: {
      id: string;
      rating: ClarificationRating;
      key: string;
    }) => getClient().rateClarification(id, rating, { idempotencyKey: key }),
    retry: (n, e) => shouldRetry(n, e),
    retryDelay,
    onSuccess: () => qc.invalidateQueries({ queryKey: ["thread", rootId] }),
  });
  return {
    ...m,
    rate: (id: string, rating: ClarificationRating) =>
      m.mutate({ id, rating, key: crypto.randomUUID() }),
  };
}
