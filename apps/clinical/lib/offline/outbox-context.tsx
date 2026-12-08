"use client";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { getClient } from "../api/client";
import type { FeedbackIn, QueryCreateIn } from "../api/contract";
import type { TurnCreateIn } from "../api/thread-contract";
import { useToast } from "@mhai/ui/toast";
import { ApiError, isHospitalNotActive } from "../api/errors";
import { useAuth } from "../auth/auth-context";
import { isClinical } from "../auth/types";
import { shouldRetry, useNetwork } from "@mhai/api-client/network";
import { titleFor, useSession } from "../session-store";
import { ownerId } from "./crypto";
import {
  createOutbox,
  turnQueueRefusal,
  TurnQueueError,
  type OutboxItem,
  type TurnFailure,
} from "./outbox";

type Ctx = {
  items: OutboxItem[];
  syncing: boolean;
  /** localId → the real query id, once a queued question reached the server. */
  resolved: Record<string, string>;
  /** The signed-in user's owner id is known. */
  ready: boolean;
  /** The first read of this user's items has finished. */
  loaded: boolean;
  /** The last read failed (no usable storage): `items` may be incomplete. */
  loadError: boolean;
  queueQuery(q: QueryCreateIn): Promise<string>;
  /** `idempotencyKey`: the key of a send that may have reached the server. */
  queueFeedback(f: FeedbackIn, idempotencyKey?: string): Promise<void>;
  /**
   * A follow-up or clarification turn on the thread of `rootId` (design
   * §4.7). Refused (`TurnQueueError`) unless the root has a server id, its
   * latest turn is finished and no other turn of it is waiting.
   */
  queueTurn(
    rootId: string,
    turn: TurnCreateIn,
    latestFinished: boolean,
    idempotencyKey?: string,
  ): Promise<void>;
  /** rootId → how many waiting turns of it have reached the server. */
  sentTurns: Record<string, number>;
  /** `id` is the item id or a question's localId. */
  discard(id: string): Promise<void>;
  clearMine(): Promise<void>;
  syncNow(): void;
};

const notSignedIn = () => Promise.reject(new Error("Not signed in"));
const EMPTY: OutboxItem[] = [];
const NO_IDS: Record<string, string> = {};
const NO_COUNTS: Record<string, number> = {};
/** Outside the provider (component tests): nothing queued, nothing to do. */
const INERT: Ctx = {
  items: EMPTY,
  syncing: false,
  resolved: NO_IDS,
  ready: false,
  loaded: true,
  loadError: false,
  queueQuery: notSignedIn,
  queueFeedback: notSignedIn,
  queueTurn: notSignedIn,
  sentTurns: {},
  discard: async () => {},
  clearMine: async () => {},
  syncNow: () => {},
};

const OutboxCtx = createContext<Ctx>(INERT);
const box = createOutbox();

type Who = { username: string; owner: string };
/** State for one user; a different signed-in user reads as empty. */
type Mine = Who & {
  items: OutboxItem[];
  loaded: boolean;
  loadError: boolean;
  resolved: Record<string, string>;
  sentTurns: Record<string, number>;
};

/** The owner, once known; queueing waits on it right after sign-in. */
type OwnerWait = {
  promise: Promise<Who>;
  resolve(w: Who): void;
  reject(e: Error): void;
  settled: boolean;
};
function ownerWait(): OwnerWait {
  const d = { settled: false } as OwnerWait;
  d.promise = new Promise<Who>((res, rej) => {
    d.resolve = (w) => {
      d.settled = true;
      res(w);
    };
    d.reject = (e) => {
      d.settled = true;
      rej(e);
    };
  });
  d.promise.catch(() => {}); // a rejection nobody awaited isn't an error
  return d;
}

/** Unsent questions and feedback, encrypted on this device, synced when online. */
export function OutboxProvider({ children }: { children: ReactNode }) {
  const { user, status, steps } = useAuth();
  const session = useSession();
  const toast = useToast();
  const { online } = useNetwork();
  const username = status === "signed_in" && user ? user.username : null;
  // Sending needs the clinical API: a clinician who finished first sign-in.
  // Anyone else's items are kept (and listed), never sent or dropped.
  const canSend =
    status === "signed_in" && isClinical(user) && steps.length === 0;
  const [mine, setMine] = useState<Mine | null>(null);
  const [syncing, setSyncing] = useState(false);
  // Bumped to start a sync from an event: the sync itself runs in an effect.
  const [kick, setKick] = useState(0);
  // Written in effects and handlers only (never during render).
  const who = useRef<OwnerWait | null>(null);
  const running = useRef(false);
  const again = useRef(false);
  const gen = useRef(0);
  // Bumped whenever the signed-in user changes: a sync started for someone
  // else stops at its next step and never touches this user's state.
  const epoch = useRef(0);

  // The signed-in user changed (sign-out included): drop the previous user's
  // decrypted items now, during render, so nothing of theirs stays in memory.
  const [mineFor, setMineFor] = useState(username);
  if (mineFor !== username) {
    setMineFor(username);
    setMine(null);
  }
  // Latest signed-in user, for async work that finishes after a change.
  const current = useRef(username);

  const cur = mine && mine.username === username ? mine : null;
  const owner = cur?.owner ?? null;
  const items = cur?.items ?? EMPTY;
  const resolved = cur?.resolved ?? NO_IDS;
  const sentTurns = cur?.sentTurns ?? NO_COUNTS;
  const loaded = username === null || (cur?.loaded ?? false);
  const loadError = cur?.loadError ?? false;

  useEffect(() => {
    epoch.current++;
    current.current = username;
    gen.current++; // a read started for the previous user is never applied
  }, [username]);

  /** Reads the items again; only the most recent read is applied. */
  const load = useCallback(async (w: Who) => {
    const n = ++gen.current;
    let list: OutboxItem[] = [];
    let failed = false;
    try {
      list = await box.list(w.owner);
    } catch {
      failed = true; // no usable storage, or the key couldn't be read
    }
    // Only for the user still signed in: never bring back someone's items.
    if (n === gen.current && w.username === current.current)
      setMine((m) => ({
        ...w,
        items: list,
        loaded: true,
        loadError: failed,
        resolved: m?.username === w.username ? m.resolved : {},
        sentTurns: m?.username === w.username ? m.sentTurns : {},
      }));
    return list;
  }, []);

  // Questions saved in an earlier session show in history while they wait.
  const restore = useEffectEvent((list: OutboxItem[]) => {
    for (const i of list)
      if (i.kind === "query" && !session.get(i.payload.localId))
        session.add({
          id: i.payload.localId,
          title: titleFor(i.payload.q),
          urgency: i.payload.q.urgency,
          createdAt: i.createdAt,
          query: i.payload.q,
          pending: i.status,
        });
  });

  useEffect(() => {
    if (!username) {
      // Still loading: callers keep waiting. Signed out: they fail.
      if (status === "signed_out") {
        who.current?.reject(new Error("Not signed in"));
        const done = ownerWait();
        done.reject(new Error("Not signed in"));
        who.current = done;
      }
      return;
    }
    let on = true;
    const wait =
      who.current && !who.current.settled
        ? who.current
        : (who.current = ownerWait());
    void ownerId(username).then(async (o) => {
      if (!on) return; // the next user's effect settles `wait`
      const w = { username, owner: o };
      wait.resolve(w);
      setMine((m) =>
        m?.username === username && m.loaded
          ? m
          : {
              ...w,
              items: [],
              loaded: false,
              loadError: false,
              resolved: {},
              sentTurns: {},
            },
      );
      const list = await load(w);
      if (on) restore(list);
    });
    return () => {
      on = false;
    };
  }, [username, status, load]);

  const sync = useEffectEvent(async () => {
    // Offline: nothing to try (and no "Sending…" flash).
    if (!cur || !canSend || !navigator.onLine) return;
    if (running.current) {
      again.current = true;
      return;
    }
    const w: Who = { username: cur.username, owner: cur.owner };
    const start = epoch.current;
    const stale = () => epoch.current !== start;
    let droppedFeedback = false;
    running.current = true;
    setSyncing(true);
    try {
      let stop = false;
      do {
        again.current = false;
        const list = await box.list(w.owner);
        // At most one waiting turn per consultation is ever sent: a second
        // one (two tabs racing on a browser without Web Locks) would be
        // asked without seeing the first one's answer. It is kept, marked
        // as not sent, for the clinician to delete.
        const turnRoots = new Set<string>();
        for (const item of list) {
          if (stale() || !navigator.onLine) return;
          if (item.status === "failed") continue;
          if (item.kind === "turn") {
            if (turnRoots.has(item.payload.rootId)) {
              await box.markFailed(item.id, "rejected");
              continue;
            }
            turnRoots.add(item.payload.rootId);
          }
          try {
            if (item.kind === "query") {
              const { q, localId } = item.payload;
              const { query_id } = await getClient().createQuery(q, {
                idempotencyKey: item.idempotencyKey,
              });
              // Signed out meanwhile: leave it for this user's next sign-in
              // (the same key makes the resend safe).
              if (stale()) return;
              await box.remove(item.id);
              if (stale()) return;
              session.replaceId(localId, query_id, {
                id: query_id,
                title: titleFor(q),
                urgency: q.urgency,
                createdAt: item.createdAt,
                query: q,
              });
              setMine((m) =>
                m?.username === w.username
                  ? { ...m, resolved: { ...m.resolved, [localId]: query_id } }
                  : m,
              );
            } else if (item.kind === "turn") {
              const { rootId, turn } = item.payload;
              const created = await getClient().createTurn(rootId, turn, {
                idempotencyKey: item.idempotencyKey,
              });
              if (stale()) return;
              session.noteTurn(rootId, created?.turn_no);
              await box.remove(item.id);
              if (stale()) return;
              setMine((m) =>
                m?.username === w.username
                  ? {
                      ...m,
                      sentTurns: {
                        ...m.sentTurns,
                        [rootId]: (m.sentTurns[rootId] ?? 0) + 1,
                      },
                    }
                  : m,
              );
            } else {
              await getClient().sendFeedback(item.payload.f, {
                idempotencyKey: item.idempotencyKey,
              });
              if (stale()) return;
              await box.remove(item.id);
            }
          } catch (e) {
            if (stale()) return;
            const code = e instanceof ApiError ? e.status : 0;
            if (code === 401) return; // auth signs out
            // Network, 5xx, timeout, rate limit or not allowed (yet; a
            // hospital still being set up, core 1.47.0): keep everything and
            // try again at the next trigger.
            if (
              code === 403 ||
              isHospitalNotActive(e) ||
              code === 408 ||
              code === 429 ||
              shouldRetry(0, e)
            ) {
              stop = true;
              break;
            }
            if (item.kind === "turn") {
              // The previous turn is still running, or a send with this
              // item's key is still in flight (409 `conflict`): wait, and
              // try again at the next trigger (the item stays waiting). A
              // key that stays reserved (a send that never finished) is
              // given up after a bounded number of tries and time.
              if (isRetryableTurnRefusal(e)) {
                if (e instanceof ApiError && e.code === "conflict")
                  await box.noteConflict(item.id);
                continue;
              }
              await box.markFailed(item.id, turnFailureOf(e));
              continue;
            }
            if (item.kind === "feedback") {
              // Rejected feedback can't be edited: drop it, and say so.
              await box.remove(item.id);
              droppedFeedback = true;
            } else {
              await box.markFailed(item.id, "rejected");
              if (stale()) return;
              session.update(item.payload.localId, { pending: "failed" });
            }
          }
        }
      } while (!stop && again.current && !stale());
    } finally {
      running.current = false;
      setSyncing(false);
      if (!stale()) {
        if (droppedFeedback)
          toast.show({
            title: "Some feedback couldn't be sent and was removed.",
            tone: "info",
          });
        await load(w);
      } else if (again.current) {
        // Someone else kicked a sync while this one was stopping.
        setKick((n) => n + 1);
      }
    }
  });

  // Triggers: sign-in (owner known), first sign-in finished, reconnect, a new
  // item, syncNow, and every 30 s while items wait. The sync checks
  // navigator.onLine itself.
  useEffect(() => {
    // A storage failure (read, remove or mark) waits for the next trigger.
    if (owner && canSend) sync().catch(() => {});
  }, [owner, online, kick, canSend]);
  useEffect(() => {
    const go = () => setKick((n) => n + 1);
    window.addEventListener("online", go);
    return () => window.removeEventListener("online", go);
  }, []);
  const waiting = items.some((i) => i.status === "waiting");
  useEffect(() => {
    if (!waiting || !online) return;
    const t = setInterval(() => setKick((n) => n + 1), 30_000);
    return () => clearInterval(t);
  }, [waiting, online]);
  // The items are stored and survive closing the tab; while offline the
  // browser still asks the user to confirm leaving.
  useEffect(() => {
    if (!waiting || online) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [waiting, online]);

  const value = useMemo<Ctx>(
    () => ({
      items,
      syncing,
      resolved,
      sentTurns,
      ready: owner !== null,
      loaded,
      loadError,
      async queueQuery(q) {
        // A question linked to a patient never waits on this device: the
        // patient's id stays in memory only (secure-build).
        if (q.patient_id !== undefined)
          throw new Error("A linked patient is never saved on this device");
        const w = await (who.current ??= ownerWait()).promise;
        const localId = `local-${crypto.randomUUID()}`;
        await box.add(w.owner, "query", { q, localId });
        await load(w);
        setKick((n) => n + 1);
        return localId;
      },
      async queueTurn(rootId, turn, latestFinished, idempotencyKey) {
        const w = await (who.current ??= ownerWait()).promise;
        // The check and the add run under one lock, across this tab's
        // clicks and every other tab: never two waiting turns of a thread.
        await withTurnLock(async () => {
          const refused = turnQueueRefusal(
            rootId,
            latestFinished,
            await box.list(w.owner),
          );
          if (refused) throw new TurnQueueError(refused);
          await box.add(w.owner, "turn", { rootId, turn }, idempotencyKey);
        });
        await load(w);
        setKick((n) => n + 1);
      },
      async queueFeedback(f, idempotencyKey) {
        const w = await (who.current ??= ownerWait()).promise;
        await box.add(w.owner, "feedback", { f }, idempotencyKey);
        await load(w);
        setKick((n) => n + 1);
      },
      async discard(id) {
        const w = await (who.current ??= ownerWait()).promise;
        const found = (await box.list(w.owner)).find(
          (i) =>
            i.id === id || (i.kind === "query" && i.payload.localId === id),
        );
        if (found) await box.remove(found.id);
        await load(w);
      },
      async clearMine() {
        const w = await (who.current ??= ownerWait()).promise;
        await box.clearOwner(w.owner);
        await load(w);
      },
      syncNow: () => setKick((n) => n + 1),
    }),
    [items, syncing, resolved, sentTurns, owner, loaded, loadError, load],
  );
  return <OutboxCtx.Provider value={value}>{children}</OutboxCtx.Provider>;
}

/**
 * A waiting turn's refusal that only means "not yet": the thread is busy
 * (409 `thread_busy`), or a send with the same Idempotency-Key is still in
 * flight (409 `conflict`). The item stays waiting and is tried again; a
 * `conflict` only until `noteConflict` gives up on it (outbox.ts).
 */
export function isRetryableTurnRefusal(e: unknown): boolean {
  return (
    e instanceof ApiError &&
    e.status === 409 &&
    (e.code === "thread_busy" || e.code === "conflict")
  );
}

/** This tab's queue of turn checks, when the browser has no Web Locks. */
let localTurnLock: Promise<unknown> = Promise.resolve();

/**
 * Runs `fn` alone: across tabs with the Web Locks API (one lock name for
 * every thread, so nothing about the consultation is in its name), and
 * always within this tab.
 */
export function withTurnLock<T>(fn: () => Promise<T>): Promise<T> {
  const locks = typeof navigator !== "undefined" ? navigator.locks : undefined;
  const run = (): Promise<T> =>
    locks?.request
      ? (locks.request("mhai-outbox-turns", () => fn()) as Promise<T>)
      : fn();
  const next = localTurnLock.then(run, run);
  localTurnLock = next.catch(() => {});
  return next;
}

/**
 * Why core refused a waiting turn (design §4.7): the thread takes no more
 * turns (closed, a cloud route, or gone), the details asked for changed, or
 * anything else. A code only, never text of the turn.
 */
function turnFailureOf(e: unknown): TurnFailure {
  if (!(e instanceof ApiError)) return "rejected";
  if (
    e.code === "thread_closed" ||
    e.code === "route_unsupported" ||
    e.status === 404
  )
    return "thread_closed";
  if (e.code === "clarification_mismatch") return "clarification_mismatch";
  return "rejected";
}

/** The offline outbox; inert (nothing queued) outside OutboxProvider. */
export function useOutbox(): Ctx {
  return useContext(OutboxCtx);
}
