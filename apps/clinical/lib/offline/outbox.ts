import type { FeedbackIn, QueryCreateIn } from "../api/contract";
import type { TurnCreateIn } from "../api/thread-contract";
import { decrypt, deviceKey, encrypt, type Sealed } from "./crypto";
import { idbAll, idbDelete, idbPut, outboxExists } from "./db";

export const OUTBOX_TTL_MS = 72 * 3_600_000;
export const isLocalId = (id: string) => id.startsWith("local-");

export interface OutboxPayload {
  query: { q: QueryCreateIn; localId: string };
  feedback: { f: FeedbackIn };
  /**
   * A follow-up or the details MHAI asked for (interactive consultations,
   * design §4.7), on the thread whose first question is `rootId`. A
   * clarification answers one specific `clarification_id`: never re-targeted.
   */
  turn: { rootId: string; turn: TurnCreateIn };
}
export type OutboxKind = keyof OutboxPayload;
type Status = "waiting" | "failed";
interface Entry {
  id: string;
  owner: string;
  kind: OutboxKind;
  createdAt: number;
  /** Strictly increasing, so items added in one millisecond keep their order. */
  seq: number;
  idempotencyKey: string;
  status: Status;
  error?: string;
  /**
   * A waiting turn refused with 409 `conflict` (its Idempotency-Key is held
   * by a send that hasn't finished): how many times, and since when.
   */
  conflicts?: { tries: number; since: number };
  sealed: Sealed;
}
export type OutboxItem = {
  [K in OutboxKind]: {
    id: string;
    kind: K;
    createdAt: number;
    seq: number;
    idempotencyKey: string;
    status: Status;
    error?: string;
    payload: OutboxPayload[K];
  };
}[OutboxKind];

/**
 * Why a turn can't wait on this device (design §4.7), or null when it can:
 * only on a thread whose first question reached the server, whose latest
 * turn is finished, and with no other turn of that thread waiting. A second
 * waiting turn would be asked without seeing the first one's answer.
 */
export type TurnQueueRefusal = "root_not_sent" | "busy" | "one_waiting";
export function turnQueueRefusal(
  rootId: string,
  latestFinished: boolean,
  items: readonly OutboxItem[],
): TurnQueueRefusal | null {
  if (isLocalId(rootId)) return "root_not_sent";
  if (!latestFinished) return "busy";
  if (
    items.some(
      (i) =>
        i.kind === "turn" &&
        i.status === "waiting" &&
        i.payload.rootId === rootId,
    )
  )
    return "one_waiting";
  return null;
}

export class TurnQueueError extends Error {
  constructor(readonly reason: TurnQueueRefusal) {
    super(`turn not queued: ${reason}`);
    this.name = "TurnQueueError";
  }
}

/**
 * Why a waiting turn failed when it was sent, as stored with the item
 * (a code only, never text of the turn), and what the screen says.
 */
export type TurnFailure =
  "thread_closed" | "clarification_mismatch" | "stuck" | "rejected";
export const TURN_FAILURE_TEXT: Record<TurnFailure, string> = {
  thread_closed:
    "This consultation can't take more questions. Start a new one?",
  clarification_mismatch:
    "The details requested have changed. Open the consultation to answer again.",
  stuck: "This question couldn't be sent. Open the consultation to try again.",
  rejected: "This couldn't be sent.",
};
export const turnFailure = (error: string | undefined): TurnFailure =>
  error === "thread_closed" ||
  error === "clarification_mismatch" ||
  error === "stuck"
    ? error
    : "rejected";

/**
 * A waiting turn that keeps getting 409 `conflict` (its Idempotency-Key is
 * reserved by a send that never finished) stops being retried once it has
 * been refused this many times AND for this long. Both: a burst of quick
 * retries can't fail a send that is really still in flight, and one retry
 * after the device slept for hours doesn't either. Then it is failed
 * (`stuck`), never retried forever.
 */
export const TURN_CONFLICT_MAX_TRIES = 5;
export const TURN_CONFLICT_MAX_MS = 10 * 60_000;

let counter = 0;

const toItem = (e: Entry, payload: unknown) =>
  ({
    id: e.id,
    kind: e.kind,
    createdAt: e.createdAt,
    seq: e.seq,
    idempotencyKey: e.idempotencyKey,
    status: e.status,
    ...(e.error ? { error: e.error } : {}),
    payload,
  }) as OutboxItem;

/** Unsent questions and feedback, AES-GCM encrypted in IndexedDB. */
export function createOutbox({
  key,
  now = () => Date.now(),
}: { key?: Promise<CryptoKey>; now?: () => number } = {}) {
  let k: Promise<CryptoKey> | undefined;
  // A key that failed to load isn't kept: the next call tries again.
  const keep = (p: Promise<CryptoKey>) => {
    k = p;
    p.catch(() => {
      if (k === p) k = undefined;
    });
    return p;
  };
  if (key) keep(key);
  const getKey = () => k ?? keep(deviceKey());

  return {
    async add<K extends OutboxKind>(
      owner: string,
      kind: K,
      payload: OutboxPayload[K],
      /** Reuse the key of a send that may have reached the server. */
      idempotencyKey: string = crypto.randomUUID(),
    ): Promise<OutboxItem> {
      const createdAt = now();
      const entry: Entry = {
        id: crypto.randomUUID(),
        owner,
        kind,
        createdAt,
        seq: createdAt * 1000 + (counter++ % 1000),
        idempotencyKey,
        status: "waiting",
        sealed: await encrypt(payload, await getKey()),
      };
      await idbPut("items", entry);
      return toItem(entry, payload);
    },

    /** This owner's items, oldest first. Purges expired items for everyone. */
    async list(owner: string): Promise<OutboxItem[]> {
      if (!(await outboxExists())) return [];
      const out: OutboxItem[] = [];
      let key: CryptoKey | undefined;
      const entries = (await idbAll<Entry>("items")).sort(
        (a, b) => a.seq - b.seq,
      );
      for (const e of entries) {
        if (now() - e.createdAt > OUTBOX_TTL_MS) {
          await idbDelete("items", e.id);
          continue;
        }
        if (e.owner !== owner) continue;
        // A key or database failure throws from here: nothing is deleted.
        key ??= await getKey();
        let payload: unknown;
        try {
          payload = await decrypt(e.sealed, key);
        } catch {
          await idbDelete("items", e.id); // unreadable (key gone): useless, so delete
          continue;
        }
        out.push(toItem(e, payload));
      }
      return out;
    },

    remove: (id: string) => idbDelete("items", id),

    /**
     * Records a 409 `conflict` for a waiting turn. Returns "failed" when it
     * has now been refused `TURN_CONFLICT_MAX_TRIES` times over at least
     * `TURN_CONFLICT_MAX_MS` (the item is marked failed, `stuck`), else
     * "waiting" (try again at the next trigger).
     */
    async noteConflict(id: string): Promise<"waiting" | "failed"> {
      const e = (await idbAll<Entry>("items")).find((x) => x.id === id);
      if (!e) return "waiting";
      const t = now();
      const conflicts = {
        tries: (e.conflicts?.tries ?? 0) + 1,
        since: e.conflicts?.since ?? t,
      };
      const stuck =
        conflicts.tries >= TURN_CONFLICT_MAX_TRIES &&
        t - conflicts.since >= TURN_CONFLICT_MAX_MS;
      await idbPut(
        "items",
        stuck
          ? { ...e, conflicts, status: "failed", error: "stuck" }
          : { ...e, conflicts },
      );
      return stuck ? "failed" : "waiting";
    },

    async markFailed(id: string, error: string) {
      const e = (await idbAll<Entry>("items")).find((x) => x.id === id);
      if (e) await idbPut("items", { ...e, status: "failed", error });
    },

    async clearOwner(owner: string) {
      if (!(await outboxExists())) return;
      for (const e of await idbAll<Entry>("items"))
        if (e.owner === owner) await idbDelete("items", e.id);
    },
  };
}
