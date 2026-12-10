import { beforeEach, describe, expect, it, vi } from "vitest";
import * as cryptoMod from "./crypto";
import {
  OUTBOX_TTL_MS,
  TURN_CONFLICT_MAX_MS,
  TURN_CONFLICT_MAX_TRIES,
  TURN_FAILURE_TEXT,
  createOutbox,
  isLocalId,
  turnFailure,
  turnQueueRefusal,
} from "./outbox";
import { idbAll, outboxExists } from "./db";

vi.mock("./crypto", async (orig) => {
  const real = await orig<typeof import("./crypto")>();
  return { ...real, deviceKey: vi.fn(real.deviceKey) };
});

const Q = {
  clinical_question: "Central chest pain for 40 minutes. Likely diagnosis?",
  urgency: "urgent" as const,
  patient_data: { age: 54, sex: "male" as const, symptoms: ["Chest pain"] },
};
const key = () =>
  crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
    "encrypt",
    "decrypt",
  ]);

beforeEach(async () => {
  await new Promise<void>((r) => {
    const req = indexedDB.deleteDatabase("mhai-outbox");
    req.onsuccess = req.onerror = req.onblocked = () => r();
  });
});

describe("outbox", () => {
  it("stores items encrypted, per owner, oldest first", async () => {
    let t = 1;
    const box = createOutbox({ key: key(), now: () => t++ });
    await box.add("owner-a", "query", { q: Q, localId: "local-1" });
    await box.add("owner-a", "feedback", {
      f: { query_id: "q9", action: "validate" },
    });
    await box.add("owner-b", "query", { q: Q, localId: "local-2" });
    const mine = await box.list("owner-a");
    expect(mine.map((i) => i.kind)).toEqual(["query", "feedback"]);
    expect(mine[0]!.payload).toEqual({ q: Q, localId: "local-1" });
    expect(mine[0]!.idempotencyKey).not.toBe(mine[1]!.idempotencyKey);
    const raw = JSON.stringify(await idbAll("items"), (_k, v) =>
      v instanceof ArrayBuffer || ArrayBuffer.isView(v) ? "<bytes>" : v,
    );
    expect(raw).not.toContain("chest pain");
    expect(raw).not.toContain("Chest pain");
  });

  it("keeps the order of items added in the same millisecond", async () => {
    const box = createOutbox({ key: key(), now: () => 5 });
    for (const n of [1, 2, 3, 4, 5])
      await box.add("o", "query", { q: Q, localId: `local-${n}` });
    const ids = (await box.list("o")).map(
      (i) => i.kind === "query" && i.payload.localId,
    );
    expect(ids).toEqual([
      "local-1",
      "local-2",
      "local-3",
      "local-4",
      "local-5",
    ]);
  });

  it("removes, fails and clears items", async () => {
    const box = createOutbox({ key: key() });
    const a = await box.add("o", "query", { q: Q, localId: "local-1" });
    const b = await box.add("o", "query", { q: Q, localId: "local-2" });
    await box.markFailed(a.id, "rejected");
    expect((await box.list("o")).find((i) => i.id === a.id)?.status).toBe(
      "failed",
    );
    await box.remove(b.id);
    expect(await box.list("o")).toHaveLength(1);
    await box.clearOwner("o");
    expect(await box.list("o")).toEqual([]);
  });

  it("forgets items older than 24 hours", async () => {
    let t = 0;
    const box = createOutbox({ key: key(), now: () => t });
    await box.add("o", "query", { q: Q, localId: "local-1" });
    t = OUTBOX_TTL_MS + 1;
    expect(await box.list("o")).toEqual([]);
    expect(await idbAll("items")).toEqual([]);
  });

  it("drops items it can't decrypt (another key)", async () => {
    await createOutbox({ key: key() }).add("o", "query", {
      q: Q,
      localId: "local-1",
    });
    expect(await createOutbox({ key: key() }).list("o")).toEqual([]);
  });

  it("never creates the database just by reading", async () => {
    const box = createOutbox({ key: key() });
    expect(await box.list("o")).toEqual([]);
    await box.clearOwner("o");
    expect(await outboxExists()).toBe(false);
  });

  it("keeps items when the device key can't be read, and retries the key", async () => {
    await createOutbox().add("o", "query", { q: Q, localId: "local-1" });
    vi.mocked(cryptoMod.deviceKey).mockRejectedValueOnce(new Error("busy"));
    const box = createOutbox();
    await expect(box.list("o")).rejects.toThrow("busy");
    expect(await idbAll("items")).toHaveLength(1);
    expect(await box.list("o")).toHaveLength(1);
  });

  it("recognises local ids", () => {
    expect(isLocalId("local-abc")).toBe(true);
    expect(isLocalId("q-1")).toBe(false);
  });

  it("stores a waiting turn encrypted, with its key and the 24-hour limit", async () => {
    let t = 1;
    const box = createOutbox({ key: key(), now: () => t });
    await box.add(
      "o",
      "turn",
      {
        rootId: "q-root",
        turn: { kind: "follow_up", question: "What if she is pregnant?" },
      },
      "k-turn",
    );
    const [item] = await box.list("o");
    expect(item).toMatchObject({ kind: "turn", idempotencyKey: "k-turn" });
    const raw = JSON.stringify(await idbAll("items"), (_k, v) =>
      v instanceof ArrayBuffer || ArrayBuffer.isView(v) ? "<bytes>" : v,
    );
    expect(raw).not.toContain("pregnant");
    expect(raw).not.toContain("q-root");
    t = 1 + OUTBOX_TTL_MS + 1;
    expect(await box.list("o")).toEqual([]);
  });
});

describe("which turns may wait on this device (design §4.7)", () => {
  const waiting = (
    rootId: string,
    status: "waiting" | "failed" = "waiting",
  ) => ({
    id: `i-${rootId}`,
    kind: "turn" as const,
    createdAt: 1,
    seq: 1,
    idempotencyKey: "k",
    status,
    payload: {
      rootId,
      turn: { kind: "follow_up" as const, question: "Synthetic follow-up" },
    },
  });

  it("only on a thread whose first question reached the server", () => {
    expect(turnQueueRefusal("local-abc", true, [])).toBe("root_not_sent");
    expect(turnQueueRefusal("q-root", true, [])).toBeNull();
  });

  it("only when the latest turn is finished", () => {
    expect(turnQueueRefusal("q-root", false, [])).toBe("busy");
  });

  it("at most one waiting turn per thread; a failed one or another thread's doesn't count", () => {
    expect(turnQueueRefusal("q-root", true, [waiting("q-root")])).toBe(
      "one_waiting",
    );
    expect(
      turnQueueRefusal("q-root", true, [waiting("q-root", "failed")]),
    ).toBeNull();
    expect(turnQueueRefusal("q-root", true, [waiting("q-other")])).toBeNull();
  });

  it("says why a sent turn failed in the stated words, from a stored code only", () => {
    expect(TURN_FAILURE_TEXT[turnFailure("thread_closed")]).toBe(
      "This consultation can't take more questions. Start a new one?",
    );
    expect(TURN_FAILURE_TEXT[turnFailure("clarification_mismatch")]).toBe(
      "The details requested have changed. Open the consultation to answer again.",
    );
    expect(TURN_FAILURE_TEXT[turnFailure("stuck")]).toBe(
      "This question couldn't be sent. Open the consultation to try again.",
    );
    expect(turnFailure("anything else")).toBe("rejected");
    expect(turnFailure(undefined)).toBe("rejected");
  });
});

describe("a turn whose key stays reserved (409 conflict)", () => {
  const TURN = {
    rootId: "q-root",
    turn: { kind: "follow_up" as const, question: "Synthetic follow-up" },
  };

  it("is given up only after enough tries AND enough time", async () => {
    let t = 1_000;
    const box = createOutbox({ key: key(), now: () => t });
    const { id } = await box.add("o", "turn", TURN);
    // A quick burst of refusals never fails it, however many.
    for (let n = 0; n < TURN_CONFLICT_MAX_TRIES * 2; n++)
      expect(await box.noteConflict(id)).toBe("waiting");
    t += TURN_CONFLICT_MAX_MS;
    expect(await box.noteConflict(id)).toBe("failed");
    const [item] = await box.list("o");
    expect(item).toMatchObject({ status: "failed", error: "stuck" });
  });

  it("a long wait with few tries doesn't fail it either", async () => {
    let t = 1_000;
    const box = createOutbox({ key: key(), now: () => t });
    const { id } = await box.add("o", "turn", TURN);
    expect(await box.noteConflict(id)).toBe("waiting");
    t += 6 * 3_600_000;
    for (let n = 2; n < TURN_CONFLICT_MAX_TRIES; n++)
      expect(await box.noteConflict(id)).toBe("waiting");
    expect(await box.noteConflict(id)).toBe("failed");
  });

  it("does nothing for an item already gone", async () => {
    const box = createOutbox({ key: key(), now: () => 1 });
    expect(await box.noteConflict("missing")).toBe("waiting");
  });
});
